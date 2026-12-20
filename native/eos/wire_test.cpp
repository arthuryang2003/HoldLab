#include "wire.hpp"

#include <iostream>

namespace {
void require(bool actual, const char* what) {
    if (!actual) throw std::runtime_error(what);
}

void base64AndIpc() {
    wire::Bytes original(wire::maxChunk), decoded;
    for (std::size_t i = 0; i < original.size(); ++i) original[i] = static_cast<std::uint8_t>(i * 37);
    auto encoded = wire::toBase64(original.data(), original.size());
    const auto stream = std::string(32, 'a');
    auto cmd = wire::Parser("{\"type\":\"data\",\"peer\":\"host\",\"streamId\":" + wire::quote(stream) +
                            ",\"data\":" + wire::quote(encoded) + "}\r").parse();
    require(cmd.get("type") == "data" && cmd.get("peer") == "host" && cmd.get("streamId") == stream, "data message");
    require(wire::isStreamId(stream, false) && !wire::isStreamId(stream, true) &&
            wire::isStreamId(stream + stream, true) && !wire::isStreamId(std::string(32, 'G'), false), "role-specific stream IDs");
    require(wire::fromBase64(cmd.get("data"), decoded) && decoded == original, "16 KiB IPC chunk");
    for (const auto* invalid : {"", "YWJ", "YR==", "YWL=", "YQ==AAAA", "Y=AA", "!!=="})
        require(!wire::fromBase64(invalid, decoded), "malformed Base64");
    original.push_back(42);
    require(!wire::fromBase64(wire::toBase64(original.data(), original.size()), decoded), "oversize Base64");
    auto start = wire::Parser(R"({"type":"start","role":"host","roomCode":"AB1C23","config":{"clientSecret":"remove\u004dE"}})").parse();
    require(wire::isRoom(start.get("roomCode")) && !wire::isRoom("ab1c23"), "six-character code validation");
    require(start.children.at("config").get("clientSecret") == "removeME", "escaped nested config");
    for (const auto* invalid : {"{\"type\":\"start\",\"type\":\"close\"}", "{\"x\":{\"y\":{}}}", "{\"x\":\"\\u0000\"}", "{} extra"}) {
        bool rejected = false;
        try { wire::Parser(invalid).parse(); }
        catch (const std::runtime_error&) { rejected = true; }
        require(rejected, "invalid JSON command accepted");
    }
}

void framing() {
    wire::Generation session{}, decoded{};
    session.client.fill(42);
    auto hello = wire::pack(wire::Kind::hello, session);
    wire::Kind kind{};
    require(wire::unpack(hello.data(), hello.size(), kind, decoded) && kind == wire::Kind::hello && decoded == session,
            "hello handshake wire format");
    session.host.fill(1);
    require(wire::isSocket(wire::hex(session.host)), "socket tag format");
    auto next = session;
    next.host[0] = 2;
    auto other = session;
    other.client.fill(7);
    require(!(next == session) && !(other == session), "streams from different peers or generations differ");
    for (const auto frame : {wire::Kind::challenge, wire::Kind::confirm, wire::Kind::ack, wire::Kind::close,
                             wire::Kind::ping, wire::Kind::pong, wire::Kind::abort}) {
        auto packet = wire::pack(frame, session);
        require(wire::unpack(packet.data(), packet.size(), kind, decoded) && kind == frame && decoded == session,
                "control packet round trip");
        packet.push_back(0);
        require(!wire::unpack(packet.data(), packet.size(), kind, decoded), "control frame with body accepted");
    }
    wire::Bytes payload(wire::maxChunk), rebuilt;
    for (std::size_t i = 0; i < payload.size(); ++i) payload[i] = static_cast<std::uint8_t>(i % 23);
    std::uint64_t sequence = 0;
    for (std::size_t i = 0; i < payload.size(); i += wire::maxPayload) {
        auto size = std::min(wire::maxPayload, payload.size() - i);
        auto packet = wire::pack(wire::Kind::data, session, payload.data() + i, payload.data() + i + size, sequence);
        require(packet.size() <= wire::maxPacket && wire::unpack(packet.data(), packet.size(), kind, decoded), "bounded data frame");
        require(kind == wire::Kind::data && decoded == session && wire::ordinal(packet.data()) == sequence++, "generation and ordinal");
        rebuilt.insert(rebuilt.end(), packet.begin() + wire::header, packet.end());
        packet[3] = 19;
        require(!wire::unpack(packet.data(), packet.size(), kind, decoded), "unknown wire version accepted");
    }
    require(rebuilt == payload && sequence > 1, "fragmented stream round trip");
    auto close = wire::pack(wire::Kind::close, session, nullptr, nullptr, UINT64_C(0x123456789abcdef0));
    require(wire::ordinal(close.data()) == UINT64_C(0x123456789abcdef0), "ordinal byte order");
    require(!wire::unpack(close.data(), wire::header - 1, kind, decoded), "truncated frame accepted");
}
} // namespace

int main() {
    try {
        base64AndIpc();
        framing();
        std::cout << "EOS wire tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
