#pragma once

#include "diagnostics.hpp"
#include "wire.hpp"
#include <windows.h>
#include <bcrypt.h>
#include <eos_sdk.h>
#include <eos_connect.h>
#include <eos_lobby.h>
#include <eos_logging.h>
#include <eos_p2p.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <memory>
#include <thread>
#include <type_traits>

namespace holdlab {
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
constexpr char bucket[] = "holdlab-eos-v1";
constexpr char roomKey[] = "holdlab_room_sha256";
constexpr char socketKey[] = "holdlab_socket";
constexpr auto deviceAuthTimeout = 40s;

inline void EOS_CALL logSdkDiagnostic(const EOS_LogMessage* message) noexcept {
    static std::atomic<unsigned> emitted{0};
    constexpr unsigned maxLines = 64;
    if (!message || emitted.load(std::memory_order_relaxed) >= maxLines) return;
    const auto category = diagnostics::classify(message->Message);
    if (category && emitted.fetch_add(1, std::memory_order_relaxed) < maxLines) {
        std::fprintf(stderr, "HoldLabEOS diagnostics: %s\n", category);
        std::fflush(stderr);
    }
}

inline void enableSdkDiagnostics() noexcept {
    wchar_t mode[2]{};
    if (GetEnvironmentVariableW(L"HOLDLAB_EOS_DIAGNOSTICS", mode, 2) != 1 || mode[0] != L'1') return;
    if (EOS_Logging_SetCallback(logSdkDiagnostic) != EOS_EResult::EOS_Success) return;
    using Category = EOS_ELogCategory;
    using Level = EOS_ELogLevel;
    EOS_Logging_SetLogLevel(Category::EOS_LC_ALL_CATEGORIES, Level::EOS_LOG_Warning);
    for (auto category : {Category::EOS_LC_Core, Category::EOS_LC_HTTP, Category::EOS_LC_Auth, Category::EOS_LC_Connect})
        EOS_Logging_SetLogLevel(category, Level::EOS_LOG_Info);
}

inline std::string id(EOS_ProductUserId user) {
    if (!EOS_ProductUserId_IsValid(user)) return {};
    char text[EOS_PRODUCTUSERID_MAX_LENGTH + 1]{};
    int32_t size = static_cast<int32_t>(sizeof(text));
    return EOS_ProductUserId_ToString(user, text, &size) == EOS_EResult::EOS_Success ? std::string{text} : std::string{};
}

inline std::string errorText(const char* stage, EOS_EResult result) {
    const auto name = EOS_EResult_ToString(result);
    return std::string(stage) + ": " + (name != nullptr ? name : "Unknown EOS result");
}
inline void check(const char* stage, EOS_EResult result) {
    if (result != EOS_EResult::EOS_Success) throw std::runtime_error(errorText(stage, result));
}

inline wire::Nonce freshNonce() {
    wire::Nonce bytes{};
    do {
        if (BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
            throw std::runtime_error("Windows RNG failed");
    } while (bytes == wire::Nonce{});
    return bytes;
}

inline std::string roomTag(const std::string& room) {
    // A public short-code lookup digest, not a password verifier or access control.
    auto input = "HoldLab:EOS:room:v1:" + room;
    BCRYPT_ALG_HANDLE provider = nullptr;
    if (BCryptOpenAlgorithmProvider(&provider, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0)
        throw std::runtime_error("Windows SHA-256 provider unavailable");
    BCRYPT_HASH_HANDLE digest = nullptr;
    std::array<std::uint8_t, 32> hash{};
    auto result = BCryptCreateHash(provider, &digest, nullptr, 0, nullptr, 0, 0);
    if (result == 0) result = BCryptHashData(digest, reinterpret_cast<PUCHAR>(input.data()), static_cast<ULONG>(input.size()), 0);
    if (result == 0) result = BCryptFinishHash(digest, hash.data(), static_cast<ULONG>(hash.size()), 0);
    if (digest != nullptr) BCryptDestroyHash(digest);
    BCryptCloseAlgorithmProvider(provider, 0);
    if (result != 0) throw std::runtime_error("Windows room lookup digest failed");
    return wire::hex(hash);
}

struct Result {
    bool done = false;
    EOS_EResult status = EOS_EResult::EOS_UnexpectedError;
    EOS_ProductUserId user = nullptr;
    EOS_ContinuanceToken token = nullptr;
    std::string lobbyId;
    template <class Callback>
    static Result& finish(const Callback* data) {
        auto& dst = *static_cast<Result*>(data->ClientData);
        dst.status = data->ResultCode;
        dst.done = true;
        return dst;
    }
};

template <class Handle,
          void (*Release)(Handle)>
using Owned = std::unique_ptr<std::remove_pointer_t<Handle>, decltype(Release)>;
using LobbyDetails = Owned<EOS_HLobbyDetails, EOS_LobbyDetails_Release>;
using LobbySearch = Owned<EOS_HLobbySearch, EOS_LobbySearch_Release>;
using LobbyModification = Owned<EOS_HLobbyModification, EOS_LobbyModification_Release>;

class Platform {
    bool initialized = false;
    EOS_HPlatform platform = nullptr;
    Result startup, cleanup, refresh;
    EOS_NotificationId expiration = EOS_INVALID_NOTIFICATIONID;
    bool refreshRequested = false;
    bool refreshing = false;

    Result& begin() { startup = Result{}; return startup; }
    void login(Result& result) {
        EOS_Connect_Credentials credentials{};
        credentials.ApiVersion = EOS_CONNECT_CREDENTIALS_API_LATEST;
        credentials.Type = EOS_EExternalCredentialType::EOS_ECT_DEVICEID_ACCESS_TOKEN;
        EOS_Connect_UserLoginInfo userInfo{};
        userInfo.ApiVersion = EOS_CONNECT_USERLOGININFO_API_LATEST;
        userInfo.DisplayName = "HoldLab Player";
        EOS_Connect_LoginOptions options{};
        options.ApiVersion = EOS_CONNECT_LOGIN_API_LATEST;
        options.Credentials = &credentials;
        options.UserLoginInfo = &userInfo;
        EOS_Connect_Login(connect, &options, &result, [](const EOS_Connect_LoginCallbackInfo* data) {
            auto& dst = Result::finish(data);
            dst.user = data->LocalUserId;
            dst.token = data->ContinuanceToken;
        });
    }
    EOS_EResult await(const char* stage, Result& result, std::chrono::milliseconds duration) const {
        const auto deadline = Clock::now() + duration;
        while (!result.done && Clock::now() < deadline) {
            tick();
            if (!result.done) std::this_thread::sleep_for(10ms);
        }
        if (!result.done) throw std::runtime_error(std::string(stage) + " timed out");
        return result.status;
    }
    void awaitOK(const char* stage, Result& result) const { check(stage, await(stage, result, 12s)); }
    static EOS_Lobby_AttributeData attr(const char* key, const char* value) {
        EOS_Lobby_AttributeData data{};
        data.ApiVersion = EOS_LOBBY_ATTRIBUTEDATA_API_LATEST;
        data.Key = key;
        data.ValueType = EOS_EAttributeType::EOS_AT_STRING;
        data.Value.AsUtf8 = value;
        return data;
    }
    void publish() {
        EOS_Lobby_UpdateLobbyModificationOptions options{};
        options.ApiVersion = EOS_LOBBY_UPDATELOBBYMODIFICATION_API_LATEST;
        options.LocalUserId = local;
        options.LobbyId = lobbyId.c_str();
        EOS_HLobbyModification handle = nullptr;
        check("EOS lobby modification", EOS_Lobby_UpdateLobbyModification(lobby, &options, &handle));
        LobbyModification modification(handle, EOS_LobbyModification_Release);
        const auto add = [&](const char* key, const char* value) {
            auto data = attr(key, value);
            EOS_LobbyModification_AddAttributeOptions addOptions{};
            addOptions.ApiVersion = EOS_LOBBYMODIFICATION_ADDATTRIBUTE_API_LATEST;
            addOptions.Attribute = &data;
            addOptions.Visibility = EOS_ELobbyAttributeVisibility::EOS_LAT_PUBLIC;
            check("EOS add lobby attribute", EOS_LobbyModification_AddAttribute(handle, &addOptions));
        };
        add(roomKey, roomDigest.c_str());
        add(socketKey, socketName.c_str());
        EOS_Lobby_UpdateLobbyOptions update{};
        update.ApiVersion = EOS_LOBBY_UPDATELOBBY_API_LATEST;
        update.LobbyModificationHandle = handle;
        auto& result = begin();
        EOS_Lobby_UpdateLobby(lobby, &update, &result, [](const EOS_Lobby_UpdateLobbyCallbackInfo* data) {
            Result::finish(data);
        });
        awaitOK("EOS publish room code", result);
    }

public:
    EOS_HConnect connect = nullptr;
    EOS_HLobby lobby = nullptr;
    EOS_HP2P p2p = nullptr;
    EOS_ProductUserId local = nullptr, owner = nullptr;
    std::string lobbyId, roomDigest, socketName;
    bool hosting = false;
    EOS_P2P_SocketId socket{};

    Platform() = default;
    Platform(const Platform&) = delete;
    Platform& operator=(const Platform&) = delete;
    ~Platform() {
        if (platform != nullptr) {
            if (expiration != EOS_INVALID_NOTIFICATIONID) EOS_Connect_RemoveNotifyAuthExpiration(connect, expiration);
            endLobby();
            EOS_Platform_Release(platform);
        }
        if (initialized) EOS_Shutdown();
    }
    void tick() const { EOS_Platform_Tick(platform); }
    void start(const wire::Object& cmd) {
        const auto& role = cmd.get("role");
        const auto& room = cmd.get("roomCode");
        if (cmd.get("type") != "start" || (role != "host" && role != "client") || !wire::isRoom(room))
            throw std::runtime_error("Expected start with host/client role and a six-character room code");
        hosting = role == "host";
        roomDigest = roomTag(room);
        const auto configIt = cmd.children.find("config");
        if (configIt == cmd.children.end()) throw std::runtime_error("EOS configuration missing");
        const auto& config = configIt->second;
        for (const char* key : {"productId", "sandboxId", "deploymentId", "clientId", "clientSecret"}) {
            const auto& value = config.get(key);
            if (value.empty() || value.size() > 1024 || !std::all_of(value.begin(), value.end(), [](unsigned char c) {
                return c >= 33 && c <= 126;
            })) throw std::runtime_error(std::string("Missing or invalid EOS field: ") + key);
        }
        EOS_InitializeOptions init{};
        init.ApiVersion = EOS_INITIALIZE_API_LATEST;
        init.ProductName = "HoldLab";
        init.ProductVersion = "1"; // Native wire protocol, not the application release number.
        check("EOS initialize", EOS_Initialize(&init));
        initialized = true;
        enableSdkDiagnostics();
        EOS_Platform_Options options{};
        options.ApiVersion = EOS_PLATFORM_OPTIONS_API_LATEST;
        options.ProductId = config.get("productId").c_str();
        options.SandboxId = config.get("sandboxId").c_str();
        options.DeploymentId = config.get("deploymentId").c_str();
        options.ClientCredentials.ClientId = config.get("clientId").c_str();
        options.ClientCredentials.ClientSecret = config.get("clientSecret").c_str();
        options.Flags = EOS_PF_DISABLE_OVERLAY;
        options.bIsServer = EOS_FALSE;
        platform = EOS_Platform_Create(&options);
        if (platform == nullptr) throw std::runtime_error("EOS platform creation failed");
        connect = EOS_Platform_GetConnectInterface(platform);
        lobby = EOS_Platform_GetLobbyInterface(platform);
        p2p = EOS_Platform_GetP2PInterface(platform);
        if (connect == nullptr || lobby == nullptr || p2p == nullptr) throw std::runtime_error("EOS interfaces unavailable");

        EOS_Connect_CreateDeviceIdOptions device{};
        device.ApiVersion = EOS_CONNECT_CREATEDEVICEID_API_LATEST;
        device.DeviceModel = "Windows PC";
        auto& deviceResult = begin();
        EOS_Connect_CreateDeviceId(connect, &device, &deviceResult, [](const EOS_Connect_CreateDeviceIdCallbackInfo* data) {
            Result::finish(data);
        });
        const auto created = await("EOS create device identity", deviceResult, deviceAuthTimeout);
        if (created != EOS_EResult::EOS_DuplicateNotAllowed) check("EOS create device identity", created);

        auto& loginResult = begin();
        login(loginResult);
        const auto status = await("EOS Device ID login", loginResult, deviceAuthTimeout);
        if (status == EOS_EResult::EOS_InvalidUser && loginResult.token != nullptr) {
            EOS_Connect_CreateUserOptions identity{};
            identity.ApiVersion = EOS_CONNECT_CREATEUSER_API_LATEST;
            identity.ContinuanceToken = loginResult.token;
            auto& identityResult = begin();
            EOS_Connect_CreateUser(connect, &identity, &identityResult, [](const EOS_Connect_CreateUserCallbackInfo* data) {
                Result::finish(data).user = data->LocalUserId;
            });
            awaitOK("EOS create product user", identityResult);
            local = identityResult.user;
        } else {
            check("EOS Device ID login", status);
            local = loginResult.user;
        }
        if (id(local).empty()) throw std::runtime_error("EOS returned an invalid local product user");
        EOS_Connect_AddNotifyAuthExpirationOptions notify{};
        notify.ApiVersion = EOS_CONNECT_ADDNOTIFYAUTHEXPIRATION_API_LATEST;
        expiration = EOS_Connect_AddNotifyAuthExpiration(connect, &notify, this,
            [](const EOS_Connect_AuthExpirationCallbackInfo* data) {
                static_cast<Platform*>(data->ClientData)->refreshRequested = true;
            });
        if (expiration == EOS_INVALID_NOTIFICATIONID) throw std::runtime_error("EOS auth expiration notification unavailable");
    }

    void refreshAuth() {
        if (refreshRequested && !refreshing) {
            refreshing = true;
            refreshRequested = false;
            refresh = Result{};
            login(refresh);
        }
        if (!refreshing || !refresh.done) return;
        check("EOS refresh Device ID", refresh.status);
        if (id(local) != id(refresh.user)) throw std::runtime_error("EOS refresh changed product user");
        refreshing = false;
    }

    void enterRoom() {
        if (hosting) createRoom();
        else joinRoom();
        socket.ApiVersion = EOS_P2P_SOCKETID_API_LATEST;
        if (!wire::isSocket(socketName) || socketName.size() >= sizeof(socket.SocketName))
            throw std::runtime_error("EOS lobby socket unavailable");
        std::copy(socketName.begin(), socketName.end(), socket.SocketName);
    }

    void makeRoomVisible() { if (hosting) publish(); }

    // A copy is a bounded, synchronous view of the local EOS lobby cache.
    LobbyDetails details() const {
        EOS_Lobby_CopyLobbyDetailsHandleOptions options{};
        options.ApiVersion = EOS_LOBBY_COPYLOBBYDETAILSHANDLE_API_LATEST;
        options.LocalUserId = local;
        options.LobbyId = lobbyId.c_str();
        EOS_HLobbyDetails handle = nullptr;
        if (EOS_Lobby_CopyLobbyDetailsHandle(lobby, &options, &handle) != EOS_EResult::EOS_Success) handle = nullptr;
        return LobbyDetails(handle, EOS_LobbyDetails_Release);
    }

private:
    void createRoom() {
        socketName = wire::hex(freshNonce());
        EOS_Lobby_CreateLobbyOptions options{};
        options.ApiVersion = EOS_LOBBY_CREATELOBBY_API_LATEST;
        options.LocalUserId = local;
        options.MaxLobbyMembers = 64;
        options.PermissionLevel = EOS_ELobbyPermissionLevel::EOS_LPL_PUBLICADVERTISED;
        options.BucketId = bucket;
        options.bDisableHostMigration = EOS_TRUE;
        auto& result = begin();
        EOS_Lobby_CreateLobby(lobby, &options, &result, [](const EOS_Lobby_CreateLobbyCallbackInfo* data) {
            auto& dst = Result::finish(data);
            if (data->ResultCode == EOS_EResult::EOS_Success && data->LobbyId != nullptr) dst.lobbyId = data->LobbyId;
        });
        awaitOK("EOS create lobby", result);
        lobbyId = result.lobbyId;
        if (lobbyId.empty()) throw std::runtime_error("EOS returned an empty lobby ID");
        owner = local;
    }

    std::string readSocket(EOS_HLobbyDetails handle) {
        EOS_LobbyDetails_CopyAttributeByKeyOptions options{};
        options.ApiVersion = EOS_LOBBYDETAILS_COPYATTRIBUTEBYKEY_API_LATEST;
        options.AttrKey = socketKey;
        EOS_Lobby_Attribute* attribute = nullptr;
        if (EOS_LobbyDetails_CopyAttributeByKey(handle, &options, &attribute) != EOS_EResult::EOS_Success) return {};
        Owned<EOS_Lobby_Attribute*, EOS_Lobby_Attribute_Release> value(attribute, EOS_Lobby_Attribute_Release);
        if (!value || !value->Data || value->Data->ValueType != EOS_EAttributeType::EOS_AT_STRING || !value->Data->Value.AsUtf8) return {};
        return value->Data->Value.AsUtf8;
    }

    void joinRoom() {
        EOS_Lobby_CreateLobbySearchOptions options{};
        options.ApiVersion = EOS_LOBBY_CREATELOBBYSEARCH_API_LATEST;
        options.MaxResults = 2; // Do not pick an arbitrary lobby on a room-code collision.
        EOS_HLobbySearch handle = nullptr;
        check("EOS create lobby search", EOS_Lobby_CreateLobbySearch(lobby, &options, &handle));
        LobbySearch search(handle, EOS_LobbySearch_Release);
        const auto setFilter = [&](const char* key, const char* value) {
            auto data = attr(key, value);
            EOS_LobbySearch_SetParameterOptions parameter{};
            parameter.ApiVersion = EOS_LOBBYSEARCH_SETPARAMETER_API_LATEST;
            parameter.Parameter = &data;
            parameter.ComparisonOp = EOS_EComparisonOp::EOS_CO_EQUAL;
            check("EOS set lobby search filter", EOS_LobbySearch_SetParameter(handle, &parameter));
        };
        setFilter(EOS_LOBBY_SEARCH_BUCKET_ID, bucket);
        setFilter(roomKey, roomDigest.c_str());
        EOS_LobbySearch_FindOptions find{};
        find.ApiVersion = EOS_LOBBYSEARCH_FIND_API_LATEST;
        find.LocalUserId = local;
        EOS_LobbySearch_GetSearchResultCountOptions countOptions{};
        countOptions.ApiVersion = EOS_LOBBYSEARCH_GETSEARCHRESULTCOUNT_API_LATEST;
        const auto deadline = Clock::now() + 14s;
        for (;;) {
            auto& result = begin();
            EOS_LobbySearch_Find(handle, &find, &result, [](const EOS_LobbySearch_FindCallbackInfo* data) {
                Result::finish(data);
            });
            const auto status = await("EOS search for room", result, 12s);
            if (status != EOS_EResult::EOS_NotFound) check("EOS search for room", status);
            const auto count = status == EOS_EResult::EOS_Success ? EOS_LobbySearch_GetSearchResultCount(handle, &countOptions) : 0;
            if (count == 1) break;
            if (count > 1) throw std::runtime_error("More than one EOS lobby has this room code; create another code");
            if (Clock::now() >= deadline) throw std::runtime_error("EOS room code not found");
            const auto retry = Clock::now() + 1s;
            while (Clock::now() < retry) { tick(); std::this_thread::sleep_for(10ms); }
        }
        EOS_LobbySearch_CopySearchResultByIndexOptions copy{};
        copy.ApiVersion = EOS_LOBBYSEARCH_COPYSEARCHRESULTBYINDEX_API_LATEST;
        EOS_HLobbyDetails found = nullptr;
        check("EOS read room", EOS_LobbySearch_CopySearchResultByIndex(handle, &copy, &found));
        LobbyDetails roomDetails(found, EOS_LobbyDetails_Release);
        EOS_LobbyDetails_GetLobbyOwnerOptions getOwner{};
        getOwner.ApiVersion = EOS_LOBBYDETAILS_GETLOBBYOWNER_API_LATEST;
        owner = EOS_LobbyDetails_GetLobbyOwner(found, &getOwner);
        if (id(owner).empty()) throw std::runtime_error("EOS lobby owner unavailable");
        if (id(owner) == id(local)) throw std::runtime_error("EOS host and client share one device identity; use a second device");
        socketName = readSocket(found);
        if (!wire::isSocket(socketName)) throw std::runtime_error("EOS lobby is missing its HoldLab transport socket");

        EOS_Lobby_JoinLobbyOptions join{};
        join.ApiVersion = EOS_LOBBY_JOINLOBBY_API_LATEST;
        join.LobbyDetailsHandle = found;
        join.LocalUserId = local;
        auto& result = begin();
        EOS_Lobby_JoinLobby(lobby, &join, &result, [](const EOS_Lobby_JoinLobbyCallbackInfo* data) {
            auto& dst = Result::finish(data);
            if (data->ResultCode == EOS_EResult::EOS_Success && data->LobbyId != nullptr) dst.lobbyId = data->LobbyId;
        });
        awaitOK("EOS join room", result);
        lobbyId = result.lobbyId;
        if (lobbyId.empty()) throw std::runtime_error("EOS joined lobby ID unavailable");
    }

    void endLobby() noexcept {
        // A create/join may have completed just as startup was being cancelled.
        const char* key = !lobbyId.empty() ? lobbyId.c_str() : startup.lobbyId.c_str();
        if (!lobby || !local || *key == '\0') return;
        if (hosting) {
            EOS_Lobby_DestroyLobbyOptions opt{};
            opt.ApiVersion = EOS_LOBBY_DESTROYLOBBY_API_LATEST;
            opt.LocalUserId = local;
            opt.LobbyId = key;
            EOS_Lobby_DestroyLobby(lobby, &opt, &cleanup, [](const EOS_Lobby_DestroyLobbyCallbackInfo* data) {
                Result::finish(data);
            });
        } else {
            EOS_Lobby_LeaveLobbyOptions opt{};
            opt.ApiVersion = EOS_LOBBY_LEAVELOBBY_API_LATEST;
            opt.LocalUserId = local;
            opt.LobbyId = key;
            EOS_Lobby_LeaveLobby(lobby, &opt, &cleanup, [](const EOS_Lobby_LeaveLobbyCallbackInfo* data) {
                Result::finish(data);
            });
        }
        const auto deadline = Clock::now() + 1500ms;
        while (!cleanup.done && Clock::now() < deadline) { tick(); std::this_thread::sleep_for(10ms); }
    }
};
} // namespace holdlab
