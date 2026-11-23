// The recalled-text block put in front of a prompt. Apart from rag_client.cpp so it
// needs no libpq.
#include "rag_client.h"

#include <iostream>
#include <sstream>

namespace rag {

namespace {
constexpr const char* kOpen  = "<context source=\"rag\">\n";
constexpr const char* kClose = "</context>\n\n";

// The first `room` bytes of `text`, less any UTF-8 character that would be split.
std::string head_utf8(const std::string& text, size_t room) {
    if (text.size() <= room) return text;
    while (room > 0 && (static_cast<unsigned char>(text[room]) & 0xC0) == 0x80) --room;
    return text.substr(0, room);
}
}  // namespace

std::string render_context_block(const std::vector<Hit>& hits, size_t max_chars, size_t* kept_out) {
    if (kept_out) *kept_out = 0;
    if (hits.empty()) return {};
    const std::string open = kOpen, close = kClose;
    std::string body;
    size_t kept = 0;
    for (; kept < hits.size(); ++kept) {
        const Hit& h = hits[kept];
        std::ostringstream os;
        os << "[#" << kept << " " << h.source_path << " chunk=" << h.chunk_idx
           << " distance=" << h.distance << "]\n";
        const std::string head = os.str();
        // Everything but this hit's text, its own newline included.
        const size_t fixed = open.size() + body.size() + head.size() + 1 + close.size();
        const size_t room = max_chars > fixed ? max_chars - fixed : 0;
        if (fixed + h.content.size() <= max_chars) {
            body += head + h.content + "\n";
            continue;
        }
        if (kept == 0) {
            const std::string text = head_utf8(h.content, room);
            if (!text.empty()) {
                std::cerr << "[rag] first recalled hit truncated from " << h.content.size()
                          << " to " << text.size() << " bytes (cap " << max_chars << ")" << std::endl;
                body += head + text + "\n";
                ++kept;
            }
        }
        break;
    }
    if (kept < hits.size())
        std::cerr << "[rag] dropped " << hits.size() - kept << " of " << hits.size()
                  << " recalled hits (cap " << max_chars << ")" << std::endl;
    if (kept_out) *kept_out = kept;
    return kept == 0 ? std::string() : open + body + close;
}

} // namespace rag
