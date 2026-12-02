package localhttp

import (
	"bufio"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
)

// GET /api/v1/diagnostics: the Windows runtime logs (read through /mnt/c)
// and the WSL ones, parsed into one newest-first list — the same shape
// RuntimeWebServer.Diagnostics.cs returned (diagnosticsStateSchema).

const diagnosticTail = 500

type diagnosticEntry struct {
	Ts       string `json:"ts"`
	Level    string `json:"level"`
	Source   string `json:"source"`
	Category string `json:"category"`
	TraceID  string `json:"trace_id"`
	Message  string `json:"message"`
	Stream   string `json:"stream"`
	Raw      string `json:"raw"`
}

func readDiagnostics(files []LogFile, query url.Values) map[string]any {
	limit := 80
	if n, err := strconv.Atoi(query.Get("limit")); err == nil {
		limit = n
	}
	limit = max(1, min(limit, 200))
	category, level, source := query.Get("category"), query.Get("level"), query.Get("source")
	trace, search := strings.ToLower(query.Get("trace")), strings.ToLower(query.Get("q"))

	var all []diagnosticEntry
	sources := make([]string, 0, len(files))
	for _, file := range files {
		sources = append(sources, file.Name)
		for _, line := range tailLines(file.Path, diagnosticTail) {
			all = append(all, parseDiagnosticLine(line, file.Name))
		}
	}
	matched := all[:0]
	for _, e := range all {
		if category != "" && !strings.EqualFold(e.Category, category) ||
			level != "" && !strings.EqualFold(e.Level, level) ||
			source != "" && !strings.EqualFold(e.Stream, source) ||
			trace != "" && !strings.Contains(strings.ToLower(e.TraceID), trace) ||
			search != "" && !strings.Contains(strings.ToLower(e.Raw), search) {
			continue
		}
		matched = append(matched, e)
	}
	sort.SliceStable(matched, func(i, j int) bool { return matched[i].Ts > matched[j].Ts })
	counts := map[string]int{}
	for _, e := range matched {
		counts[strings.ToLower(e.Category)]++
	}
	entries := matched
	if len(entries) > limit {
		entries = entries[:limit]
	}
	return map[string]any{
		"available": true,
		"sources":   sources,
		"entries":   entries,
		"counts":    counts,
	}
}

func tailLines(path string, n int) []string {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	lines := make([]string, 0, n)
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	for scanner.Scan() {
		if len(lines) == n {
			copy(lines, lines[1:])
			lines = lines[:n-1]
		}
		line := scanner.Text()
		if len(line) > 8192 {
			line = line[:8192]
		}
		lines = append(lines, line)
	}
	return lines
}

func parseDiagnosticLine(line, stream string) diagnosticEntry {
	return diagnosticEntry{
		Ts:       diagnosticField(line, "ts"),
		Level:    diagnosticField(line, "level"),
		Source:   diagnosticField(line, "source"),
		Category: diagnosticField(line, "category"),
		TraceID:  diagnosticField(line, "trace_id"),
		Message:  diagnosticField(line, "message"),
		Stream:   stream,
		Raw:      line,
	}
}

// diagnosticField reads key="quoted \"value\"" or key=bare from a log line
// (first occurrence, as the C# reader did).
func diagnosticField(line, key string) string {
	marker := key + "="
	start := strings.Index(line, marker)
	if start < 0 {
		return ""
	}
	start += len(marker)
	if start < len(line) && line[start] == '"' {
		var b strings.Builder
		escaped := false
		for _, c := range line[start+1:] {
			if escaped {
				switch c {
				case 'n':
					b.WriteRune('\n')
				case 'r':
					b.WriteRune('\r')
				case 't':
					b.WriteRune('\t')
				default:
					b.WriteRune(c)
				}
				escaped = false
				continue
			}
			if c == '\\' {
				escaped = true
				continue
			}
			if c == '"' {
				break
			}
			b.WriteRune(c)
		}
		return b.String()
	}
	end := strings.IndexByte(line[start:], ' ')
	if end < 0 {
		return line[start:]
	}
	return line[start : start+end]
}
