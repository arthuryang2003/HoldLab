#pragma once

#include <initializer_list>
#include <string_view>

namespace holdlab::diagnostics {

inline unsigned numberAfter(std::string_view text, std::initializer_list<std::string_view> markers,
                            unsigned minDigits, unsigned maxDigits) noexcept {
    for (const auto marker : markers) {
        auto pos = text.find(marker);
        while (pos != std::string_view::npos) {
            auto suffix = text.substr(pos + marker.size());
            const auto start = suffix.find_first_not_of(" \t:=([\"");
            if (start != std::string_view::npos) {
                suffix.remove_prefix(start);
                unsigned value = 0, count = 0;
                while (count < suffix.size() && suffix[count] >= '0' && suffix[count] <= '9') {
                    if (count == maxDigits) break;
                    value = value * 10 + static_cast<unsigned>(suffix[count++] - '0');
                }
                if (count >= minDigits &&
                    (count == suffix.size() || std::string_view(" \t\r\n]})\",;(").find(suffix[count]) != std::string_view::npos))
                    return value;
            }
            pos = text.find(marker, pos + marker.size());
        }
    }
    return 0;
}

// This boundary returns only complete compile-time literals, never a substring of an SDK message.
// Input is borrowed only for the callback and only the first 4096 bytes are examined.
inline const char* classify(const char* raw) noexcept {
    if (!raw) return nullptr;
    char lower[4096];
    std::size_t size = 0;
    for (; size < sizeof(lower) && raw[size]; ++size) {
        const char c = raw[size];
        lower[size] = c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c;
    }
    // Do not treat a number at the end of a truncated message as complete.
    if (size == sizeof(lower)) lower[size - 1] = '!';
    const std::string_view text{lower, size};
    const auto has = [text](std::initializer_list<std::string_view> terms) noexcept {
        for (const auto term : terms) if (text.find(term) != std::string_view::npos) return true;
        return false;
    };
    if (has({"invalid_client", "invalid client", "client credentials are invalid"}))
        return "category=invalid_client";
    if (has({"clientpolicymissingaction", "client_policy_missing_action", "insufficient_permissions", "no permission for action",
             "not enabled in the client policy", "not allowed by the client policy", "policy denied"}))
        return "category=client_policy";

    switch (numberAfter(text, {"libcurl error", "curl error", "curl code"}, 1, 2)) {
    case 5: return "category=dns curl=5";
    case 6: return "category=dns curl=6";
    case 7: return "category=network curl=7";
    case 22: return "category=http curl=22";
    case 28: return "category=timeout curl=28";
    case 35: return "category=tls curl=35";
    case 51: return "category=tls curl=51";
    case 52: return "category=network curl=52";
    case 55: return "category=network curl=55";
    case 56: return "category=network curl=56";
    case 58: return "category=tls curl=58";
    case 60: return "category=tls curl=60";
    case 77: return "category=tls curl=77";
    case 83: return "category=tls curl=83";
    case 90: return "category=tls curl=90";
    case 92: return "category=network curl=92";
    }

    const auto httpStatus = numberAfter(text, {"httpstatuscode", "httpstatus", "http status code", "http status", "http response code",
                                                "response code", "http/1.1 ", "http/2 ", "http/3 ", "http "}, 3, 3);
    if (httpStatus >= 400 && httpStatus <= 499) return "category=http_4xx";
    if (httpStatus >= 500 && httpStatus <= 599) return "category=http_5xx";
    if (has({"could not resolve host", "couldn't resolve host", "could not resolve proxy", "couldn't resolve proxy",
             "dns lookup failed", "name resolution failed", "getaddrinfo failed"}))
        return "category=dns";
    if (has({"ssl connect error", "ssl certificate problem", "certificate verify failed", "certificate verification failed",
             "ssl handshake failed", "tls handshake failed", "tls alert"}))
        return "category=tls";
    if (has({"timed out", "timeout expired", "connection timeout", "request timeout", "eos_timedout"}))
        return "category=timeout";
    if (has({"connection refused", "connection reset", "connect failed", "failed to connect", "network unreachable",
             "network is unreachable", "eos_noconnection", "network error"}))
        return "category=network";
    return nullptr;
}

} // namespace holdlab::diagnostics
