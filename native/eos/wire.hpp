#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <map>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace wire {
using Bytes = std::vector<std::uint8_t>;
constexpr std::size_t maxChunk = 16384;
constexpr std::size_t maxLine = 24576;
constexpr std::size_t maxPacket = 1024;
using Nonce = std::array<std::uint8_t, 16>;
struct Generation {
    Nonce client{}, host{};
    bool operator==(const Generation& other) const { return client == other.client && host == other.host; }
};
constexpr std::size_t ordinalOffset = 5 + 2 * sizeof(Nonce);
constexpr std::size_t header = ordinalOffset + sizeof(std::uint64_t);
constexpr std::size_t maxPayload = maxPacket - header;

enum class Kind : std::uint8_t { hello = 1, challenge, confirm, ack, data, close, ping, pong, abort };
inline Bytes pack(Kind type, const Generation& generation, const std::uint8_t* first = nullptr,
                  const std::uint8_t* last = nullptr, std::uint64_t ordinal = 0) {
    Bytes buf{'H', 'L', 'B', 1, static_cast<std::uint8_t>(type)};
    buf.reserve(header + (first == nullptr ? 0 : static_cast<std::size_t>(last - first)));
    buf.insert(buf.end(), generation.client.begin(), generation.client.end());
    buf.insert(buf.end(), generation.host.begin(), generation.host.end());
    for (int shift = 56; shift >= 0; shift -= 8) buf.push_back(static_cast<std::uint8_t>(ordinal >> shift));
    if (first != nullptr) buf.insert(buf.end(), first, last);
    return buf;
}

inline bool unpack(const std::uint8_t* data, std::size_t n, Kind& kind, Generation& generation) {
    if (n < header || n > maxPacket || data[0] != 'H' || data[1] != 'L' || data[2] != 'B' || data[3] != 1 ||
        data[4] < static_cast<std::uint8_t>(Kind::hello) || data[4] > static_cast<std::uint8_t>(Kind::abort)) return false;
    kind = static_cast<Kind>(data[4]);
    if ((kind == Kind::data) != (n > header)) return false;
    std::copy_n(data + 5, generation.client.size(), generation.client.begin());
    std::copy_n(data + 5 + generation.client.size(), generation.host.size(), generation.host.begin());
    return generation.client != Nonce{} && ((kind == Kind::hello) == (generation.host == Nonce{}));
}

inline std::uint64_t ordinal(const std::uint8_t* data) {
    std::uint64_t result = 0;
    for (std::size_t i = ordinalOffset; i < header; ++i) result = (result << 8) | data[i];
    return result;
}

template <std::size_t N>
inline std::string hex(const std::array<std::uint8_t, N>& bytes) {
    const char* alphabet = "0123456789abcdef";
    std::string out;
    for (const auto b : bytes) {
        out += alphabet[b >> 4];
        out += alphabet[b & 15];
    }
    return out;
}

inline bool isHex(std::string_view text, std::size_t length) {
    return text.size() == length && std::all_of(text.begin(), text.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

inline bool isSocket(std::string_view text) { return isHex(text, 32); }
inline bool isStreamId(std::string_view text, bool hosting) { return isHex(text, hosting ? 64 : 32); }

inline bool isRoom(std::string_view text) {
    return text.size() == 6 && std::all_of(text.begin(), text.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z');
    });
}

inline constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
inline std::string toBase64(const std::uint8_t* bytes, std::size_t size) {
    std::string out;
    out.reserve((size + 2) / 3 * 4);
    for (std::size_t i = 0; i < size; i += 3) {
        const auto a = bytes[i];
        const auto b = i + 1 < size ? bytes[i + 1] : 0;
        const auto c = i + 2 < size ? bytes[i + 2] : 0;
        out += alphabet[a >> 2];
        out += alphabet[((a & 3) << 4) | (b >> 4)];
        out += i + 1 < size ? alphabet[((b & 15) << 2) | (c >> 6)] : '=';
        out += i + 2 < size ? alphabet[c & 63] : '=';
    }
    return out;
}

inline bool fromBase64(std::string_view text, Bytes& bytes) {
    bytes.clear();
    if (text.empty() || text.size() % 4 != 0 || text.size() > (maxChunk + 2) / 3 * 4) return false;
    bytes.reserve(text.size() / 4 * 3);
    for (std::size_t i = 0; i < text.size(); i += 4) {
        const auto a = alphabet.find(text[i]), b = alphabet.find(text[i + 1]);
        const bool padC = text[i + 2] == '=', padD = text[i + 3] == '=';
        const auto c = padC ? 0 : alphabet.find(text[i + 2]);
        const auto d = padD ? 0 : alphabet.find(text[i + 3]);
        if (a == std::string_view::npos || b == std::string_view::npos || c == std::string_view::npos ||
            d == std::string_view::npos || ((padC || padD) && i + 4 != text.size()) ||
            (padC && (!padD || (b & 15))) || (!padC && padD && (c & 3))) return false;
        bytes.push_back(static_cast<std::uint8_t>((a << 2) | (b >> 4)));
        if (!padC) bytes.push_back(static_cast<std::uint8_t>((b << 4) | (c >> 2)));
        if (!padD) bytes.push_back(static_cast<std::uint8_t>((c << 6) | d));
    }
    return bytes.size() <= maxChunk;
}

// The fixed IPC schema has objects and strings only; fields never contain NUL.
// Restrict escaped \u code points to printable ASCII (all identifiers are ASCII).
struct Object {
    std::map<std::string, std::string> values;
    std::map<std::string, Object> children;
    const std::string& get(const std::string& name) const {
        static const std::string missing;
        const auto it = values.find(name);
        return it == values.end() ? missing : it->second;
    }
};

class Parser {
    std::string_view line;
    std::size_t pos = 0;
    [[noreturn]] static void fail() { throw std::runtime_error("Invalid helper JSON command"); }
    void space() {
        while (pos < line.size() && (line[pos] == ' ' || line[pos] == '\t' || line[pos] == '\r' || line[pos] == '\n')) ++pos;
    }
    bool eat(char c) {
        space();
        if (pos == line.size() || line[pos] != c) return false;
        ++pos;
        return true;
    }
    std::string string() {
        if (!eat('"')) fail();
        std::string out;
        while (pos < line.size()) {
            auto c = line[pos++];
            if (c == '"') return out;
            if (static_cast<unsigned char>(c) < 32) fail();
            if (c == '\\') {
                if (pos == line.size()) fail();
                c = line[pos++];
                if (c == 'u') {
                    if (line.size() - pos < 4) fail();
                    unsigned n = 0;
                    for (int i = 0; i < 4; ++i) {
                        const auto x = line[pos++];
                        n *= 16;
                        if (x >= '0' && x <= '9') n += x - '0';
                        else if (x >= 'a' && x <= 'f') n += x - 'a' + 10;
                        else if (x >= 'A' && x <= 'F') n += x - 'A' + 10;
                        else fail();
                    }
                    if (n < 32 || n > 126) fail();
                    c = static_cast<char>(n);
                } else if (c != '"' && c != '\\' && c != '/') fail();
            }
            out += c;
        }
        fail();
    }
    Object object(unsigned depth) {
        if (depth > 1 || !eat('{')) fail();
        Object out;
        if (eat('}')) return out;
        do {
            const auto key = string();
            if (!eat(':') || out.values.count(key) || out.children.count(key)) fail();
            space();
            if (pos < line.size() && line[pos] == '{') out.children.emplace(key, object(depth + 1));
            else out.values.emplace(key, string());
        } while (eat(','));
        if (!eat('}')) fail();
        return out;
    }
public:
    explicit Parser(std::string_view input) : line(input) {}
    Object parse() {
        if (line.size() > maxLine) fail();
        auto result = object(0);
        space();
        if (pos != line.size()) fail();
        return result;
    }
};

inline std::string quote(std::string_view text) {
    std::string out = "\"";
    for (const auto c : text) {
        if (c == '"' || c == '\\') out += '\\';
        if (static_cast<unsigned char>(c) >= 32) out += c;
    }
    out += '"';
    return out;
}
} // namespace wire
