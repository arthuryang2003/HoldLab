#include "diagnostics.hpp"

#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void expect(const char* input, std::string_view expected) {
    const char* result = holdlab::diagnostics::classify(input);
    if ((result == nullptr && !expected.empty()) || (result != nullptr && expected != result))
        throw std::runtime_error("unexpected EOS diagnostic classification");
}
} // namespace

int main() {
    try {
        expect(nullptr, {});
        expect("", {});
        expect("Authorization: Bearer synthetic-token; clientSecret=synthetic-secret; https://example.invalid", {});
        expect("LogEOS: libcurl error: 6 (Could not resolve host: private.example.invalid)", "category=dns curl=6");
        expect("LogEOSHTTP: CURl error = [35] https://example.invalid/private", "category=tls curl=35");
        expect("libcurl error 28 (an operation timed out) private-id", "category=timeout curl=28");
        expect("httpStatus=[401], ErrorCode=[errors.com.epicgames.common.oauth.invalid_client], token=synthetic-token",
               "category=invalid_client");
        expect("EOS_ClientPolicyMissingAction", "category=client_policy");
        expect("HTTP/2 403 Forbidden; requestId=fake", "category=http_4xx");
        expect("HttpStatusCode: [503], requestId=sample", "category=http_5xx");
        expect("Could not resolve host: private.example.invalid", "category=dns");
        expect("SSL certificate problem: synthetic key", "category=tls");
        expect("Operation timed out: private-id", "category=timeout");
        expect("Connection refused: private.example.invalid", "category=network");
        expect("HTTP Status: 200; curl error: 0", {});
        expect("curl info message cache 9; correlation 600123; curl error: 6013", {});
        expect("HTTP status: 4007", {});
        expect("HTTP status: 500x", {});
        const auto truncated = std::string(4082, 'x') + "curl error: 28" + "9876543210";
        expect(truncated.c_str(), {});
        std::cout << "EOS diagnostic tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
