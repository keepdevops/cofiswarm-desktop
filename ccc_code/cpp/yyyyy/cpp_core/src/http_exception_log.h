#pragma once
// A route handler that throws must never fail silently. Without an exception
// handler, httplib turns it into an empty HTTP 500 and logs nothing, so an
// unexpected input (say a json type_error from value() on a wrong-typed field)
// left no trace. Installed on the proxy and the coordinator; routes still catch
// and answer their own expected errors.

#include "httplib.h"

#include <exception>
#include <iostream>
#include <string>

namespace http_exception_log {

inline void install(httplib::Server& svr, const char* service) {
    svr.set_exception_handler([service](const httplib::Request& req, httplib::Response& res,
                                        std::exception_ptr ep) {
        std::string why = "a non-standard exception";
        try {
            std::rethrow_exception(ep);
        } catch (const std::exception& e) {
            why = e.what();
        } catch (...) {
            why = "a non-standard exception (not derived from std::exception)";
        }
        std::cerr << "❌ [" << service << "] unhandled error in " << req.method << " " << req.path
                  << ": " << why << std::endl;
        res.status = 500;
        res.set_content(std::string(R"({"error":"internal error in )") + service + R"(; see its log"})",
                        "application/json");
    });
}

} // namespace http_exception_log
