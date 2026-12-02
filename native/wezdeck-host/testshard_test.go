package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The package's tests run one after another (they use t.Setenv, a shared
// HOME and package-level state, so t.Parallel is out), and about 20 of them
// drive real tmux / git / scripts for a second or more: a plain `go test` took
// ~60 s, 137 s before 3be81609. TestMain therefore splits a full run across
// copies of this test binary: every copy is its own process with its own temp
// HOME and state files (TestMain), so they share nothing but /tmp names, which
// the fixtures already make unique.
//
// Only a full run is split: -run, -skip, -list, benchmarks, fuzzing,
// profiles, coverage and `go test -json` (test2json reads one stream) run as
// before. WEZDECK_GO_TEST_SHARDS sets the number of processes (1 = off).
const shardChildEnv = "WEZDECK_GO_TEST_SHARD_CHILD"

func runSharded() (int, bool) {
	if os.Getenv(shardChildEnv) != "" {
		return 0, false
	}
	if !flag.Parsed() {
		flag.Parse()
	}
	for _, name := range []string{"test.run", "test.skip", "test.list", "test.bench", "test.fuzz",
		"test.coverprofile", "test.gocoverdir", "test.cpuprofile", "test.memprofile",
		"test.blockprofile", "test.mutexprofile", "test.trace", "test.shuffle"} {
		if f := flag.Lookup(name); f != nil && f.Value.String() != "" && f.Value.String() != "off" {
			return 0, false
		}
	}
	if f := flag.Lookup("test.v"); f != nil && f.Value.String() == "test2json" {
		return 0, false
	}
	workers := runtime.NumCPU() / 2
	if workers > 8 {
		workers = 8
	}
	if v, err := strconv.Atoi(os.Getenv("WEZDECK_GO_TEST_SHARDS")); err == nil {
		workers = v
	}
	if workers < 2 {
		return 0, false
	}
	names, err := listTests()
	if err != nil || len(names) < 2*workers {
		return 0, false
	}
	// Strided chunks: tests of one file sit next to each other in the list
	// and the slow ones cluster (session_new_*, session_switch_*), so test i
	// goes to chunk i % n. A queue of small chunks evens out the rest.
	n := workers * 4
	chunks := make([][]string, n)
	for i, name := range names {
		chunks[i%n] = append(chunks[i%n], name)
	}
	queue := make(chan []string, n)
	for _, chunk := range chunks {
		if len(chunk) > 0 {
			queue <- chunk
		}
	}
	close(queue)

	started := time.Now()
	var mu sync.Mutex
	failed := 0
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for chunk := range queue {
				out, err := runChunk(chunk)
				mu.Lock()
				// one chunk's output at a time, never interleaved
				os.Stdout.Write(out)
				if err != nil {
					failed++
					fmt.Printf("shard failed (%v): %s\n", err, strings.Join(chunk, " "))
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if testing_verbose() {
		fmt.Printf("sharded: %d tests in %d processes, %.1fs\n", len(names), workers, time.Since(started).Seconds())
	}
	if failed > 0 {
		fmt.Println("FAIL")
		return 1, true
	}
	fmt.Println("PASS")
	return 0, true
}

func testing_verbose() bool {
	f := flag.Lookup("test.v")
	return f != nil && f.Value.String() == "true"
}

// listTests asks this binary for its top-level tests (-test.list).
func listTests() ([]string, error) {
	cmd := exec.Command(os.Args[0], "-test.list", ".*")
	cmd.Env = append(os.Environ(), shardChildEnv+"=1")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var names []string
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "Test") {
			names = append(names, strings.TrimSpace(line))
		}
	}
	return names, nil
}

// runChunk runs the named tests in a child with the parent's own flags
// (-test.v, -test.count, -test.timeout, -test.failfast …) plus -test.run.
func runChunk(names []string) ([]byte, error) {
	quoted := make([]string, len(names))
	for i, name := range names {
		quoted[i] = regexp.QuoteMeta(name)
	}
	args := append([]string{}, os.Args[1:]...)
	args = append(args, "-test.run", "^("+strings.Join(quoted, "|")+")$")
	cmd := exec.Command(os.Args[0], args...)
	cmd.Env = append(os.Environ(), shardChildEnv+"=1")
	var buf bytes.Buffer
	cmd.Stdout, cmd.Stderr = &buf, &buf
	err := cmd.Run()
	return buf.Bytes(), err
}
