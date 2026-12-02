package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// dotnetEscape mimics System.Text.Json's default encoder, which the Windows
// Runtime uses when it forwards a page's write to the WSL bridge.
func dotnetEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case strings.ContainsRune("\"<>&'+`", r) || r > 127 || r < 32:
			fmt.Fprintf(&b, `\u%04X`, r)
		case r == '\\':
			b.WriteString(`\\`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func TestDiagSubmitAcceptsDotnetEscapedChunk(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_CONTROL", filepath.Join(t.TempDir(), "relay.sock"))
	r := &relay{}
	defer r.serveControl()()

	// a full 36K-char chunk of snapshot JSON, quote-dense like the real one
	event := `{"kind":"chat-pin","pinned":true,"reason":"翻历史"},`
	chunk := strings.Repeat(event, 36*1024/len([]rune(event))+1)
	chunk = string([]rune(chunk)[:36*1024])
	body := `{"id":"0000000000000000","client":"abcdef0123456789","seq":0,"total":1,"data":"` +
		dotnetEscape(chunk) + `","client_op":"op"}`
	if len(body) <= 48<<10+4096 {
		t.Fatalf("test body %d bytes does not exceed the old cap", len(body))
	}
	_, err := relayControlCall("POST", "/diag/submit", []byte(body))
	// passes the client check and reaches the request lookup
	if err == nil || !strings.Contains(err.Error(), "no such diagnostics request") {
		t.Fatalf("want the request lookup error, got %v", err)
	}
}

func TestDiagSubmitReportsTruncatedOrBrokenChunk(t *testing.T) {
	t.Setenv("WEZDECK_RELAY_CONTROL", filepath.Join(t.TempDir(), "relay.sock"))
	r := &relay{}
	defer r.serveControl()()

	_, err := relayControlCall("POST", "/diag/submit", []byte(`{"client":"abcdef0123456789","data":"`))
	if err == nil || !strings.Contains(err.Error(), "bad diagnostics chunk") {
		t.Fatalf("want a parse error, got %v", err)
	}
	huge := `{"client":"abcdef0123456789","data":"` + strings.Repeat("x", diagSubmitBodyMax) + `"}`
	_, err = relayControlCall("POST", "/diag/submit", []byte(huge))
	if err == nil || !strings.Contains(err.Error(), "over") {
		t.Fatalf("want an over-size error, got %v", err)
	}
}
