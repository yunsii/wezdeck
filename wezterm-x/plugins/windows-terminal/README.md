# Windows Terminal

On-demand tmux client for Windows/WSL. `bin/launch.sh` returns the Windows
executable and argv to the Runtime, or starts the client directly.

`bin/theme.sh install|check|uninstall` owns only
`%LOCALAPPDATA%/Microsoft/Windows Terminal/Fragments/WezDeck/theme.json`.
It reads `settings.json` to identify the current default profile and adds the
WezDeck color scheme to that profile. It never rewrites `settings.json` or the
user's font choice. Install is idempotent; a fragment changed outside the
installer is left untouched with an error. `sync-runtime.sh` runs install and
check when this is the selected terminal plugin. To revert, select `wezterm`
in `local/shared.env`, sync, then run `bin/theme.sh uninstall`.
