_G.WEZTERM_RUNTIME_DIR = 'wezterm-x'

local wezterm = {
  config_dir = '.',
  default_wsl_domains = function() return {} end,
  on = function() error('minimal UI must not register GUI control events') end,
}
local palette = {
  foreground = '#fff', background = '#000', cursor_bg = '#fff',
  cursor_fg = '#000', cursor_border = '#fff', selection_bg = '#333',
  selection_fg = '#fff', scrollbar_thumb = '#555', split = '#555',
  ansi = {}, brights = {}, indexed = {}, tab_bar_background = '#000',
  tab_active_bg = '#111', tab_active_fg = '#fff',
  tab_inactive_bg = '#000', tab_inactive_fg = '#aaa',
  tab_hover_bg = '#222', tab_hover_fg = '#fff',
  new_tab_bg = '#000', new_tab_fg = '#fff',
  new_tab_hover_bg = '#222', new_tab_hover_fg = '#fff',
}
local constants = {
  palette = palette,
  fonts = { terminal = 'monospace', window = 'monospace' },
  host_os = 'linux', runtime_mode = 'posix-local', appearance = {},
}
local config = {}
dofile('wezterm-x/lua/minimal_ui.lua').apply {
  wezterm = wezterm, config = config, constants = constants,
  runtime_dir = 'wezterm-x',
}

assert(config.font == 'monospace')
assert(config.colors.background == '#000')
assert(config.window_padding.left == 0 and config.enable_tab_bar)
assert(type(config.keys) == 'table' and #config.keys == 0)
assert(type(config.mouse_bindings) == 'table' and #config.mouse_bindings == 0)
print('minimal-ui: 5 passed')
