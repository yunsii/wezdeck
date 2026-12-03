package habit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/hostlog"

	"github.com/yunsii/wezdeck/native/wezdeck-host/internal/wezrepo"
)

type scheduledTimer struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Service     string `json:"service,omitempty"`
	Scope       string `json:"scope"`
	Enabled     bool   `json:"enabled"`
	Manageable  bool   `json:"manageable"`
	Active      bool   `json:"active"`
	Next        string `json:"next,omitempty"`
	Last        string `json:"last,omitempty"`
	Result      string `json:"result,omitempty"`
}

type scheduledCron struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Expression  string `json:"expression"`
	Enabled     bool   `json:"enabled"`
}

type scheduledExternal struct {
	Kind       string `json:"kind"`
	Rule       string `json:"rule"`
	Health     string `json:"health"`
	LastStatus string `json:"last_status,omitempty"`
	Last       string `json:"last,omitempty"`
	Next       string `json:"next,omitempty"`
}

var timerNamePattern = regexp.MustCompile(`^[A-Za-z0-9_@.:-]+\.timer$`)
var cronEntryPattern = regexp.MustCompile(`^\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$`)
var cronMacroPattern = regexp.MustCompile(`^\s*(@(?:yearly|annually|monthly|weekly|daily|hourly|reboot))\s+(.+)$`)
var cronEnvPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)

func scheduleCommand(binary string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, binary, args...)
	out, err := command.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%s failed: %w", filepath.Base(binary), err)
	}
	return string(out), nil
}

func scheduleSystemctl(scope string, args ...string) (string, error) {
	binary := os.Getenv("WEZDECK_SCHEDULE_SYSTEMCTL")
	if binary == "" {
		binary = "systemctl"
	}
	if scope == "user" {
		args = append([]string{"--user"}, args...)
	}
	return scheduleCommand(binary, args...)
}

func scheduleCrontab(args ...string) (string, error) {
	binary := os.Getenv("WEZDECK_SCHEDULE_CRONTAB")
	if binary == "" {
		binary = "crontab"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, binary, args...).CombinedOutput()
	if err != nil {
		if len(args) == 1 && args[0] == "-l" && strings.Contains(string(out), "no crontab for") {
			return "", nil
		}
		return "", fmt.Errorf("crontab failed: %w", err)
	}
	return string(out), nil
}

func scheduleCronSource() string {
	if path := os.Getenv("WEZDECK_SCHEDULE_CRON_SOURCE"); path != "" {
		return path
	}
	return filepath.Join(wezrepo.Root(), "wezterm-x", "local", "crontab")
}

func scheduleTimestamp(microseconds int64) string {
	if microseconds <= 0 {
		return ""
	}
	return time.UnixMicro(microseconds).Format(time.RFC3339)
}

func parseUnitProperties(output string) map[string]string {
	properties := make(map[string]string)
	for _, line := range strings.Split(output, "\n") {
		key, value, ok := strings.Cut(line, "=")
		if ok {
			properties[key] = value
		}
	}
	return properties
}

func listScheduledTimers(scope string) ([]scheduledTimer, error) {
	filesJSON, err := scheduleSystemctl(scope, "list-unit-files", "--type=timer", "--all", "--no-pager", "--output=json")
	if err != nil {
		return nil, err
	}
	var files []struct {
		Name  string `json:"unit_file"`
		State string `json:"state"`
	}
	if err := json.Unmarshal([]byte(filesJSON), &files); err != nil {
		return nil, err
	}
	if len(files) > 128 {
		return nil, errors.New("too many timer units")
	}
	timersJSON, err := scheduleSystemctl(scope, "list-timers", "--all", "--no-pager", "--output=json")
	if err != nil {
		return nil, err
	}
	var runtime []struct {
		Name    string `json:"unit"`
		Service string `json:"activates"`
		Next    int64  `json:"next"`
		Last    int64  `json:"last"`
	}
	if err := json.Unmarshal([]byte(timersJSON), &runtime); err != nil {
		return nil, err
	}
	byName := make(map[string]scheduledTimer, len(files))
	for _, file := range files {
		if !timerNamePattern.MatchString(file.Name) {
			continue
		}
		byName[file.Name] = scheduledTimer{
			Name: file.Name, Scope: scope, Enabled: file.State == "enabled",
			Manageable: scope == "user" && (file.State == "enabled" || file.State == "disabled"),
		}
	}
	for _, item := range runtime {
		timer, ok := byName[item.Name]
		if !ok {
			if !timerNamePattern.MatchString(item.Name) {
				continue
			}
			timer = scheduledTimer{Name: item.Name, Scope: scope}
		}
		timer.Next, timer.Last = scheduleTimestamp(item.Next), scheduleTimestamp(item.Last)
		timer.Service = item.Service
		byName[item.Name] = timer
	}
	items := make([]scheduledTimer, 0, len(byName))
	for name, timer := range byName {
		properties, err := scheduleSystemctl(scope, "show", name, "-p", "Description", "-p", "ActiveState", "-p", "Unit")
		if err != nil {
			return nil, err
		}
		values := parseUnitProperties(properties)
		timer.Description = values["Description"]
		timer.Active = values["ActiveState"] == "active"
		if timer.Service == "" {
			timer.Service = values["Unit"]
		}
		if scope == "user" && strings.HasSuffix(timer.Service, ".service") {
			if result, err := scheduleSystemctl(scope, "show", timer.Service, "-p", "Result"); err == nil {
				timer.Result = parseUnitProperties(result)["Result"]
			}
		}
		items = append(items, timer)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

func cronJobID(line string, occurrence int) string {
	sum := sha256.Sum256([]byte(line))
	return hex.EncodeToString(sum[:8]) + fmt.Sprintf("-%d", occurrence)
}

func parseCronJobs(contents string) []scheduledCron {
	jobs := make([]scheduledCron, 0)
	seen := make(map[string]int)
	description := ""
	for _, original := range strings.Split(contents, "\n") {
		line := strings.TrimSpace(original)
		if line == "" {
			description = ""
			continue
		}
		enabled := true
		if strings.HasPrefix(line, "# wezdeck-disabled ") {
			line = strings.TrimPrefix(line, "# wezdeck-disabled ")
			enabled = false
		} else if strings.HasPrefix(line, "#") {
			if description == "" {
				description = strings.TrimSpace(strings.TrimPrefix(line, "#"))
			}
			continue
		}
		if cronEnvPattern.MatchString(line) {
			continue
		}
		expression, command := "", ""
		if parts := cronEntryPattern.FindStringSubmatch(line); parts != nil {
			expression, command = strings.Join(parts[1:6], " "), parts[6]
		} else if parts := cronMacroPattern.FindStringSubmatch(line); parts != nil {
			expression, command = parts[1], parts[2]
		} else {
			continue
		}
		fields := strings.Fields(command)
		if len(fields) == 0 {
			continue
		}
		seen[line]++
		jobs = append(jobs, scheduledCron{
			ID: cronJobID(line, seen[line]), Name: filepath.Base(fields[0]),
			Description: description, Expression: expression, Enabled: enabled,
		})
		description = ""
	}
	return jobs
}

func readScheduledCron() ([]scheduledCron, bool, error) {
	installed, err := scheduleCrontab("-l")
	if err != nil {
		return nil, false, err
	}
	source, err := os.ReadFile(scheduleCronSource())
	if errors.Is(err, os.ErrNotExist) {
		return parseCronJobs(installed), false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return parseCronJobs(installed), string(source) == installed, nil
}

func readFe1Schedule() ([]scheduledExternal, bool) {
	url := os.Getenv("WEZDECK_SCHEDULE_FE1_URL")
	if url == "off" {
		return []scheduledExternal{}, false
	}
	if url == "" {
		url = "http://127.0.0.1:5175/schedule"
	}
	client := http.Client{Timeout: 1500 * time.Millisecond}
	response, err := client.Get(url)
	if err != nil {
		return []scheduledExternal{}, false
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return []scheduledExternal{}, false
	}
	var source []struct {
		Kind       string `json:"kind"`
		Rule       string `json:"rule"`
		Health     string `json:"health"`
		LastStatus string `json:"lastStatus"`
		Last       string `json:"lastEndedAt"`
		Next       string `json:"nextAt"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&source); err != nil || len(source) > 32 {
		return []scheduledExternal{}, false
	}
	items := make([]scheduledExternal, 0, len(source))
	for _, item := range source {
		items = append(items, scheduledExternal{
			Kind: item.Kind, Rule: item.Rule, Health: item.Health,
			LastStatus: item.LastStatus, Last: item.Last, Next: item.Next,
		})
	}
	return items, true
}

func ScheduledTasks() (any, error) {
	user, err := listScheduledTimers("user")
	if err != nil {
		return nil, err
	}
	system, err := listScheduledTimers("system")
	if err != nil {
		return nil, err
	}
	cron, synced, err := readScheduledCron()
	if err != nil {
		return nil, err
	}
	fe1, fe1Available := readFe1Schedule()
	return map[string]any{
		"user_timers": user, "system_timers": system, "cron": cron, "cron_synced": synced,
		"fe1": fe1, "fe1_available": fe1Available,
	}, nil
}

func changeCronJob(id string, enabled bool) error {
	sourcePath := scheduleCronSource()
	lock, err := os.OpenFile(sourcePath+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	old, err := os.ReadFile(sourcePath)
	if err != nil {
		return err
	}
	installed, err := scheduleCrontab("-l")
	if err != nil || installed != string(old) {
		return errors.New("installed crontab differs from its source file")
	}
	lines := strings.Split(string(old), "\n")
	seen := make(map[string]int)
	matched := false
	for index, original := range lines {
		line := strings.TrimSpace(original)
		current := true
		if strings.HasPrefix(line, "# wezdeck-disabled ") {
			line = strings.TrimPrefix(line, "# wezdeck-disabled ")
			current = false
		}
		if strings.HasPrefix(line, "#") || cronEnvPattern.MatchString(line) {
			continue
		}
		if cronEntryPattern.FindStringSubmatch(line) == nil && cronMacroPattern.FindStringSubmatch(line) == nil {
			continue
		}
		seen[line]++
		if cronJobID(line, seen[line]) != id {
			continue
		}
		matched = true
		if current == enabled {
			return nil
		}
		if enabled {
			lines[index] = line
		} else {
			lines[index] = "# wezdeck-disabled " + line
		}
		break
	}
	if !matched {
		return errors.New("cron job no longer exists")
	}
	next := []byte(strings.Join(lines, "\n"))
	if err := writeHabitOverride(sourcePath, next); err != nil {
		return err
	}
	if _, err := scheduleCrontab(sourcePath); err != nil {
		_ = writeHabitOverride(sourcePath, old)
		return err
	}
	return nil
}

func ControlScheduledTask(args json.RawMessage) (any, error) {
	var request struct {
		Kind    string `json:"kind"`
		ID      string `json:"id"`
		Op      string `json:"op"`
		Enabled *bool  `json:"enabled"`
	}
	if err := json.Unmarshal(args, &request); err != nil {
		return nil, err
	}
	switch request.Kind {
	case "timer":
		if !timerNamePattern.MatchString(request.ID) {
			return nil, errors.New("invalid timer name")
		}
		items, err := listScheduledTimers("user")
		if err != nil {
			return nil, err
		}
		var timer *scheduledTimer
		for i := range items {
			if items[i].Name == request.ID {
				timer = &items[i]
				break
			}
		}
		if timer == nil || !timer.Manageable {
			return nil, errors.New("user timer not found")
		}
		switch request.Op {
		case "set_enabled":
			if request.Enabled == nil {
				return nil, errors.New("enabled is required")
			}
			verb := "disable"
			if *request.Enabled {
				verb = "enable"
			}
			if _, err := scheduleSystemctl("user", verb, "--now", timer.Name); err != nil {
				return nil, err
			}
		case "run_now":
			if !strings.HasSuffix(timer.Service, ".service") {
				return nil, errors.New("timer service unavailable")
			}
			if _, err := scheduleSystemctl("user", "start", "--no-block", timer.Service); err != nil {
				return nil, err
			}
		default:
			return nil, errors.New("unknown timer operation")
		}
	case "cron":
		if request.Op != "set_enabled" || request.Enabled == nil {
			return nil, errors.New("unknown cron operation")
		}
		if err := changeCronJob(request.ID, *request.Enabled); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("unknown scheduled task kind")
	}
	hostlog.Logf("scheduled_task", "kind=%s op=%s outcome=ok", request.Kind, request.Op)
	return ScheduledTasks()
}
