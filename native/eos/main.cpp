#include "platform.hpp"

#include <cstring>
#include <deque>
#include <optional>
#include <set>

namespace holdlab {
namespace {
constexpr std::uint8_t channel = 42;
constexpr std::size_t queueLimit = 512 * 1024;
constexpr auto openTimeout = 20s;
constexpr auto idleTimeout = 30s;

void emit(std::string_view type, std::string_view peer = {}, std::string_view streamId = {},
          std::string_view key = {}, std::string_view value = {}) {
    std::string line = "{\"type\":" + wire::quote(type);
    if (!peer.empty()) line += ",\"peer\":" + wire::quote(peer);
    if (!streamId.empty()) line += ",\"streamId\":" + wire::quote(streamId);
    if (!key.empty()) line += "," + wire::quote(key) + ":" + wire::quote(value);
    std::cout << line << '}' << std::endl;
}

class Input {
    HANDLE handle = GetStdHandle(STD_INPUT_HANDLE);
    DWORD kind = GetFileType(handle);
    std::string buffered;
public:
    bool eof = false;
    Input() {
        if (kind != FILE_TYPE_PIPE && kind != FILE_TYPE_DISK)
            throw std::runtime_error("HoldLabEOS requires redirected standard input");
    }
    void pump() {
        if (eof) return;
        DWORD available = 8192;
        if (kind == FILE_TYPE_PIPE && !PeekNamedPipe(handle, nullptr, 0, nullptr, &available, nullptr)) {
            if (GetLastError() != ERROR_BROKEN_PIPE && GetLastError() != ERROR_PIPE_NOT_CONNECTED)
                throw std::runtime_error("HoldLabEOS input pipe unavailable");
            eof = true;
            return;
        }
        if (available == 0) return;
        char data[8192];
        DWORD n = 0;
        if (!ReadFile(handle, data, std::min(available, static_cast<DWORD>(sizeof(data))), &n, nullptr)) {
            if (GetLastError() != ERROR_BROKEN_PIPE && GetLastError() != ERROR_PIPE_NOT_CONNECTED)
                throw std::runtime_error("Cannot read HoldLabEOS input");
            eof = true;
            return;
        }
        if (n == 0) eof = true;
        else buffered.append(data, n);
    }
    std::optional<std::string> next() {
        const auto end = buffered.find('\n');
        if (end == std::string::npos) {
            if (buffered.size() > wire::maxLine || (eof && !buffered.empty()))
                throw std::runtime_error("Oversize or unterminated HoldLabEOS input line");
            return std::nullopt;
        }
        if (end > wire::maxLine) throw std::runtime_error("Oversize HoldLabEOS input line");
        auto line = buffered.substr(0, end);
        buffered.erase(0, end + 1);
        return line;
    }
};

enum class Phase { idle, challenge, ack, open, closing };
struct Peer {
    EOS_ProductUserId remote = nullptr;
    Phase phase = Phase::idle;
    std::string streamId;
    wire::Generation active{};
    std::optional<wire::Generation> candidate;
    Clock::time_point candidateDeadline{}, deadline{}, retryHello{}, lastRx{}, nextPing{};
    std::uint64_t sent = 0, received = 0;
    std::deque<wire::Bytes> outbound, beforeOpen;
    std::size_t queued = 0, pending = 0;
    Clock::time_point blockedSince{};
};

class Bridge {
    Platform& eos;
    std::string localId, hostId;
    EOS_NotificationId requests = EOS_INVALID_NOTIFICATIONID, closed = EOS_INVALID_NOTIFICATIONID;
    std::map<std::string, Peer> peers;
    std::set<std::string> members, disconnected;
    struct Request { EOS_ProductUserId user; Clock::time_point expire; };
    std::map<std::string, Request> waiting;
    Clock::time_point nextRoster{};

    std::string_view label(const std::string& key) const { return eos.hosting ? std::string_view(key) : "host"; }
    bool ours(const EOS_P2P_SocketId* s) const {
        return s && std::strncmp(s->SocketName, eos.socket.SocketName, sizeof(s->SocketName)) == 0;
    }
    EOS_EResult accept(EOS_ProductUserId remote) {
        EOS_P2P_AcceptConnectionOptions options{};
        options.ApiVersion = EOS_P2P_ACCEPTCONNECTION_API_LATEST;
        options.LocalUserId = eos.local;
        options.RemoteUserId = remote;
        options.SocketId = &eos.socket;
        return EOS_P2P_AcceptConnection(eos.p2p, &options);
    }
    EOS_EResult send(EOS_ProductUserId remote, const wire::Bytes& packet) {
        EOS_P2P_SendPacketOptions options{};
        options.ApiVersion = EOS_P2P_SENDPACKET_API_LATEST;
        options.LocalUserId = eos.local;
        options.RemoteUserId = remote;
        options.SocketId = &eos.socket;
        options.Channel = channel;
        options.DataLengthBytes = static_cast<uint32_t>(packet.size());
        options.Data = packet.data();
        options.bAllowDelayedDelivery = EOS_TRUE;
        options.Reliability = EOS_EPacketReliability::EOS_PR_ReliableOrdered;
        options.bDisableAutoAcceptConnection = EOS_TRUE;
        return EOS_P2P_SendPacket(eos.p2p, &options);
    }
    static bool enqueue(Peer& peer, wire::Bytes packet) {
        if (peer.queued + packet.size() > queueLimit) return false;
        peer.queued += packet.size();
        peer.outbound.push_back(std::move(packet));
        return true;
    }
    static bool enqueueData(Peer& peer, const wire::Bytes& data) {
        for (std::size_t i = 0; i < data.size(); i += wire::maxPayload) {
            const auto length = std::min(wire::maxPayload, data.size() - i);
            if (!enqueue(peer, wire::pack(wire::Kind::data, peer.active, data.data() + i, data.data() + i + length, peer.sent++)))
                return false;
        }
        return true;
    }
    void fail(const std::string& key, Peer& peer, const char* reason, bool notifyRemote = true) {
        if (reason) std::cerr << "HoldLabEOS stream: " << reason << '\n';
        if (notifyRemote && peer.active.host != wire::Nonce{})
            send(peer.remote, wire::pack(wire::Kind::abort, peer.active));
        if (peer.phase == Phase::open || (!eos.hosting && (peer.phase == Phase::challenge || peer.phase == Phase::ack)))
            emit("close", label(key), peer.streamId);
        const auto remote = peer.remote;
        peer = Peer{};
        peer.remote = remote;
    }

    void refreshRoster() {
        const auto now = Clock::now();
        if (!eos.hosting || now < nextRoster) return;
        nextRoster = now + 250ms;
        const auto details = eos.details();
        if (!details) return;
        std::set<std::string> next;
        EOS_LobbyDetails_GetMemberCountOptions count{};
        count.ApiVersion = EOS_LOBBYDETAILS_GETMEMBERCOUNT_API_LATEST;
        const auto n = EOS_LobbyDetails_GetMemberCount(details.get(), &count);
        EOS_LobbyDetails_GetMemberByIndexOptions member{};
        member.ApiVersion = EOS_LOBBYDETAILS_GETMEMBERBYINDEX_API_LATEST;
        for (member.MemberIndex = 0; member.MemberIndex < n; ++member.MemberIndex) {
            auto key = id(EOS_LobbyDetails_GetMemberByIndex(details.get(), &member));
            if (!key.empty() && key != localId) next.insert(std::move(key));
        }
        for (auto& [key, peer] : peers) {
            if (next.count(key) == 0) fail(key, peer, nullptr, false);
        }
        members = std::move(next);
    }
    void acceptWaiting() {
        const auto now = Clock::now();
        for (auto it = waiting.begin(); it != waiting.end();) {
            if (now >= it->second.expire) it = waiting.erase(it);
            else if (eos.hosting ? members.count(it->first) != 0 : it->first == hostId) {
                const auto result = accept(it->second.user);
                if (result != EOS_EResult::EOS_Success) std::cerr << errorText("EOS accept peer", result) << '\n';
                it = waiting.erase(it);
            } else ++it;
        }
    }

    void startStream(Peer& peer) {
        peer.phase = Phase::open;
        peer.lastRx = Clock::now();
        peer.nextPing = peer.lastRx + 6s;
        peer.sent = 0;
        peer.received = 0;
    }
    void receiveOne(const std::string& key, EOS_ProductUserId user, const std::uint8_t* data, std::size_t size) {
        wire::Kind kind{};
        wire::Generation gen{};
        if (!wire::unpack(data, size, kind, gen)) return;
        const auto now = Clock::now();
        auto it = peers.find(key);
        if (eos.hosting && kind == wire::Kind::hello) {
            if (it == peers.end()) it = peers.try_emplace(key).first;
            auto& peer = it->second;
            peer.remote = user;
            if (peer.active.client == gen.client || (peer.candidate && peer.candidate->client == gen.client)) return;
            gen.host = freshNonce();
            peer.candidate = gen;
            peer.candidateDeadline = now + openTimeout;
            if (!enqueue(peer, wire::pack(wire::Kind::challenge, gen))) fail(key, peer, "outgoing queue full");
            return;
        }
        if (it == peers.end()) return;
        auto& peer = it->second;
        if (eos.hosting && kind == wire::Kind::confirm && peer.candidate && *peer.candidate == gen && now < peer.candidateDeadline) {
            if (peer.phase == Phase::open) emit("close", label(key), peer.streamId);
            peer = Peer{}; // Drop all bytes belonging to the previous logical stream.
            peer.remote = user;
            peer.active = gen;
            peer.streamId = wire::hex(gen.client) + wire::hex(gen.host);
            startStream(peer);
            enqueue(peer, wire::pack(wire::Kind::ack, gen));
            emit("open", label(key), peer.streamId);
            return;
        }
        if (!eos.hosting && kind == wire::Kind::challenge && peer.phase == Phase::challenge && peer.active.client == gen.client) {
            peer.active = gen;
            peer.phase = Phase::ack;
            if (!enqueue(peer, wire::pack(wire::Kind::confirm, gen))) fail(key, peer, "outgoing queue full");
            return;
        }
        if (!(peer.active == gen)) return;
        if (!eos.hosting && kind == wire::Kind::ack && peer.phase == Phase::ack) {
            startStream(peer);
            while (!peer.beforeOpen.empty()) {
                if (!enqueueData(peer, peer.beforeOpen.front())) { fail(key, peer, "outgoing queue full"); return; }
                peer.beforeOpen.pop_front();
            }
            peer.pending = 0;
            emit("open", label(key), peer.streamId);
            return;
        }
        if (kind == wire::Kind::abort) { fail(key, peer, nullptr, false); return; }
        if (peer.phase != Phase::open) return;
        if (kind == wire::Kind::data || kind == wire::Kind::close) {
            const auto sequence = wire::ordinal(data);
            if (sequence < peer.received) return;
            if (sequence != peer.received) { fail(key, peer, "reliable packet gap"); return; }
            ++peer.received;
        }
        peer.lastRx = now;
        if (kind == wire::Kind::data)
            emit("data", label(key), peer.streamId, "data", wire::toBase64(data + wire::header, size - wire::header));
        else if (kind == wire::Kind::close) fail(key, peer, nullptr, false);
        else if (kind == wire::Kind::ping && !enqueue(peer, wire::pack(wire::Kind::pong, gen)))
            fail(key, peer, "outgoing queue full");
    }

    void receive() {
        // Allocate EOS's actual packet limit so non-HoldLab packets cannot clog the channel.
        std::array<std::uint8_t, EOS_P2P_MAX_PACKET_SIZE> bytes{};
        static_assert(wire::maxPacket <= EOS_P2P_MAX_PACKET_SIZE, "HoldLab packet exceeds EOS limit");
        EOS_P2P_ReceivePacketOptions options{};
        options.ApiVersion = EOS_P2P_RECEIVEPACKET_API_LATEST;
        options.LocalUserId = eos.local;
        options.MaxDataSizeBytes = static_cast<uint32_t>(bytes.size());
        options.RequestedChannel = &channel;
        for (int i = 0; i < 256; ++i) {
            EOS_ProductUserId peer = nullptr;
            EOS_P2P_SocketId socket{};
            socket.ApiVersion = EOS_P2P_SOCKETID_API_LATEST;
            uint8_t receivedChannel = 0;
            uint32_t length = 0;
            const auto result = EOS_P2P_ReceivePacket(eos.p2p, &options, &peer, &socket, &receivedChannel, bytes.data(), &length);
            if (result == EOS_EResult::EOS_NotFound) break;
            check("EOS receive packet", result);
            if (receivedChannel != channel || !ours(&socket) || length > bytes.size()) continue;
            const auto key = id(peer);
            if (key.empty() || (eos.hosting ? members.count(key) == 0 : key != hostId)) continue;
            receiveOne(key, peer, bytes.data(), length);
        }
    }

    void flush() {
        const auto now = Clock::now();
        for (auto it = peers.begin(); it != peers.end();) {
            const auto& key = it->first;
            auto& peer = it->second;
            if (peer.candidate && now >= peer.candidateDeadline) peer.candidate.reset();
            if ((peer.phase == Phase::challenge || peer.phase == Phase::ack) && now >= peer.deadline)
                fail(key, peer, "EOS peer handshake timed out");
            if (peer.phase == Phase::challenge && now >= peer.retryHello && peer.outbound.empty()) {
                enqueue(peer, wire::pack(wire::Kind::hello, peer.active));
                peer.retryHello = now + 2s;
            }
            if (peer.phase == Phase::open) {
                if (now - peer.lastRx >= idleTimeout) fail(key, peer, "EOS peer heartbeat timed out");
                else if (now >= peer.nextPing && peer.outbound.empty()) {
                    enqueue(peer, wire::pack(wire::Kind::ping, peer.active));
                    peer.nextPing = now + 6s;
                }
            }
            for (int i = 0; i < 32 && !peer.outbound.empty(); ++i) {
                const auto result = send(peer.remote, peer.outbound.front());
                if (result == EOS_EResult::EOS_LimitExceeded) {
                    if (peer.blockedSince == Clock::time_point{}) peer.blockedSince = now;
                    if (now - peer.blockedSince >= 8s) fail(key, peer, "EOS send queue remained full");
                    break;
                }
                if (result != EOS_EResult::EOS_Success) {
                    const auto why = errorText("EOS send packet", result);
                    fail(key, peer, why.c_str(), false);
                    break;
                }
                peer.blockedSince = {};
                peer.queued -= peer.outbound.front().size();
                peer.outbound.pop_front();
            }
            if (peer.outbound.empty() && (peer.phase == Phase::closing || (peer.phase == Phase::idle && !peer.candidate)))
                it = peers.erase(it);
            else ++it;
        }
    }

public:
    explicit Bridge(Platform& platform) : eos(platform), localId(id(eos.local)), hostId(id(eos.owner)) {}
    ~Bridge() {
        if (requests != EOS_INVALID_NOTIFICATIONID) EOS_P2P_RemoveNotifyPeerConnectionRequest(eos.p2p, requests);
        if (closed != EOS_INVALID_NOTIFICATIONID) EOS_P2P_RemoveNotifyPeerConnectionClosed(eos.p2p, closed);
        EOS_P2P_CloseConnectionsOptions options{};
        options.ApiVersion = EOS_P2P_CLOSECONNECTIONS_API_LATEST;
        options.LocalUserId = eos.local;
        options.SocketId = &eos.socket;
        EOS_P2P_CloseConnections(eos.p2p, &options);
    }
    void listen() {
        EOS_P2P_SetRelayControlOptions relay{};
        relay.ApiVersion = EOS_P2P_SETRELAYCONTROL_API_LATEST;
        relay.RelayControl = EOS_ERelayControl::EOS_RC_AllowRelays;
        check("EOS relay configuration", EOS_P2P_SetRelayControl(eos.p2p, &relay));
        EOS_P2P_AddNotifyPeerConnectionRequestOptions request{};
        request.ApiVersion = EOS_P2P_ADDNOTIFYPEERCONNECTIONREQUEST_API_LATEST;
        request.LocalUserId = eos.local;
        request.SocketId = &eos.socket;
        requests = EOS_P2P_AddNotifyPeerConnectionRequest(eos.p2p, &request, this,
            [](const EOS_P2P_OnIncomingConnectionRequestInfo* data) {
                auto& self = *static_cast<Bridge*>(data->ClientData);
                if (!self.ours(data->SocketId) || self.waiting.size() >= 128) return;
                auto key = id(data->RemoteUserId);
                if (key.empty() || key == self.localId || (!self.eos.hosting && key != self.hostId)) return;
                self.waiting.try_emplace(std::move(key), Request{data->RemoteUserId, Clock::now() + openTimeout});
            });
        EOS_P2P_AddNotifyPeerConnectionClosedOptions close{};
        close.ApiVersion = EOS_P2P_ADDNOTIFYPEERCONNECTIONCLOSED_API_LATEST;
        close.LocalUserId = eos.local;
        close.SocketId = &eos.socket;
        closed = EOS_P2P_AddNotifyPeerConnectionClosed(eos.p2p, &close, this,
            [](const EOS_P2P_OnRemoteConnectionClosedInfo* data) {
                auto& self = *static_cast<Bridge*>(data->ClientData);
                if (!self.ours(data->SocketId)) return;
                auto key = id(data->RemoteUserId);
                if (self.peers.count(key)) self.disconnected.insert(std::move(key));
            });
        if (requests == EOS_INVALID_NOTIFICATIONID || closed == EOS_INVALID_NOTIFICATIONID)
            throw std::runtime_error("EOS P2P connection notifications unavailable");
    }
    void pump() {
        eos.tick();
        eos.refreshAuth();
        for (const auto& key : disconnected) {
            auto it = peers.find(key);
            if (it != peers.end()) {
                fail(key, it->second, nullptr, false);
                peers.erase(it);
            }
        }
        disconnected.clear();
        refreshRoster();
        acceptWaiting();
        receive();
        flush();
    }
    void command(const wire::Object& cmd) {
        const auto& type = cmd.get("type");
        const auto& peerName = cmd.get("peer");
        const auto& streamId = cmd.get("streamId");
        if (peerName.empty() || (!eos.hosting && peerName != "host") || !wire::isStreamId(streamId, eos.hosting))
            throw std::runtime_error("Invalid HoldLabEOS peer command");
        const auto& key = eos.hosting ? peerName : hostId;
        if (type == "open" && !eos.hosting) {
            auto& peer = peers[key];
            if (peer.streamId == streamId) return;
            fail(key, peer, nullptr);
            peer.remote = eos.owner;
            peer.phase = Phase::challenge;
            peer.streamId = streamId;
            peer.active.client = freshNonce();
            peer.deadline = Clock::now() + openTimeout;
            peer.retryHello = Clock::now();
            const auto result = accept(peer.remote);
            if (result != EOS_EResult::EOS_Success) {
                const auto why = errorText("EOS accept lobby owner", result);
                fail(key, peer, why.c_str(), false);
            }
            return;
        }
        if (type != "data" && type != "close") throw std::runtime_error("Unknown HoldLabEOS command type");
        const auto it = peers.find(key);
        // Old TCP writes can reach stdin after we have published a new stream for this PUID.
        if (it == peers.end() || it->second.streamId != streamId) return;
        auto& peer = it->second;
        if (type == "close") {
            if (peer.phase == Phase::open || peer.phase == Phase::ack) {
                const bool queued = enqueue(peer, wire::pack(wire::Kind::close, peer.active, nullptr, nullptr, peer.sent));
                peer.phase = Phase::closing;
                peer.beforeOpen.clear();
                peer.pending = 0;
                if (!queued) fail(key, peer, "outgoing queue full");
            } else if (peer.phase == Phase::challenge) peer = Peer{};
            return;
        }
        wire::Bytes data;
        if (!wire::fromBase64(cmd.get("data"), data)) throw std::runtime_error("Invalid HoldLabEOS data chunk");
        if (peer.phase == Phase::open) {
            if (!enqueueData(peer, data)) fail(key, peer, "outgoing queue full");
        } else if (peer.phase == Phase::challenge || peer.phase == Phase::ack) {
            if (peer.pending + data.size() > queueLimit / 2 || peer.beforeOpen.size() == 1024) fail(key, peer, "pre-open queue full");
            else {
                peer.pending += data.size();
                peer.beforeOpen.push_back(std::move(data));
            }
        }
    }
};
} // namespace
} // namespace holdlab

int main() {
    using namespace holdlab;
    try {
        Input input;
        std::optional<std::string> start;
        while (!start && !input.eof) {
            input.pump();
            start = input.next();
            if (!start && !input.eof) std::this_thread::sleep_for(5ms);
        }
        if (!start) return 0;
        Platform eos;
        eos.start(wire::Parser(*start).parse());
        start.reset();
        eos.enterRoom();
        Bridge bridge(eos);
        bridge.listen();
        eos.makeRoomVisible();
        emit("ready");
        while (!input.eof) {
            bridge.pump();
            input.pump();
            while (auto request = input.next()) bridge.command(wire::Parser(*request).parse());
            if (!std::cout.good()) break;
            if (!input.eof) std::this_thread::sleep_for(5ms);
        }
        return 0;
    } catch (const std::exception& error) {
        emit("error", {}, {}, "message", error.what());
        return 1;
    }
}
