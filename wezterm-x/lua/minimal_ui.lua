-- The default WezTerm surface is deliberately small. Web owns sessions,
-- workspaces, agent status and actions; this module only supplies a usable
-- terminal window with the selected theme and the default tmux program.
local M = {}

local function join_path(...)
  return table.concat({ ... }, package.config:sub(1, 1))
end

local function load_module(runtime_dir, name)
  return dofile(join_path(runtime_dir, 'lua', name .. '.lua'))
end

function M.apply(opts)
  local wezterm = opts.wezterm
  local config = opts.config
  local constants = opts.constants
  local palette = constants.palette
  local runtime_dir = opts.runtime_dir
  local runtime = load_module(runtime_dir, 'ui/runtime')

  config.font = constants.fonts.terminal
  config.font_size = 12.0
  config.line_height = 1.0
  if constants.default_domain and constants.default_domain ~= '' then
    config.default_domain = constants.default_domain
  end

  local default_program = runtime.default_wsl_tmux_program(constants)
  if default_program then config.default_prog = default_program end

  local wsl_domains = runtime.configured_wsl_domains(wezterm, constants)
  if wsl_domains then config.wsl_domains = wsl_domains end

  config.window_decorations = 'RESIZE'
  config.window_padding = { left = 0, right = 0, top = 0, bottom = 0 }
  local appearance = constants.appearance or {}
  if appearance.front_end then config.front_end = appearance.front_end end
  if appearance.window_background_opacity ~= nil then
    config.window_background_opacity = appearance.window_background_opacity
  end
  if appearance.text_background_opacity ~= nil then
    config.text_background_opacity = appearance.text_background_opacity
  end
  if constants.host_os == 'windows' and appearance.win32_system_backdrop then
    config.win32_system_backdrop = appearance.win32_system_backdrop
  end
  if constants.host_os == 'macos' and appearance.macos_window_background_blur then
    config.macos_window_background_blur = appearance.macos_window_background_blur
  end

  config.use_fancy_tab_bar = false
  config.enable_tab_bar = true
  config.show_tabs_in_tab_bar = true
  config.tab_bar_at_bottom = true
  config.tab_max_width = 24
  config.show_new_tab_button_in_tab_bar = false
  config.colors = {
    foreground = palette.foreground,
    background = palette.background,
    cursor_bg = palette.cursor_bg,
    cursor_fg = palette.cursor_fg,
    cursor_border = palette.cursor_border,
    selection_bg = palette.selection_bg,
    selection_fg = palette.selection_fg,
    scrollbar_thumb = palette.scrollbar_thumb,
    split = palette.split,
    ansi = palette.ansi,
    brights = palette.brights,
    indexed = palette.indexed,
    tab_bar = {
      background = palette.tab_bar_background,
      inactive_tab_edge = palette.tab_bar_background,
      active_tab = { bg_color = palette.tab_active_bg, fg_color = palette.tab_active_fg },
      inactive_tab = { bg_color = palette.tab_inactive_bg, fg_color = palette.tab_inactive_fg },
      inactive_tab_hover = { bg_color = palette.tab_hover_bg, fg_color = palette.tab_hover_fg },
      new_tab = { bg_color = palette.new_tab_bg, fg_color = palette.new_tab_fg },
      new_tab_hover = { bg_color = palette.new_tab_hover_bg, fg_color = palette.new_tab_hover_fg },
    },
  }
  config.window_frame = {
    font = constants.fonts.window,
    font_size = 10.0,
    active_titlebar_bg = palette.tab_bar_background,
    inactive_titlebar_bg = palette.tab_bar_background,
  }
  config.command_palette_bg_color = palette.background
  config.command_palette_fg_color = palette.foreground

  -- Leave WezTerm's native key handling intact. Web and tmux own commands.
  config.keys = {}
  config.mouse_bindings = {}
  config.default_cursor_style = 'BlinkingBlock'
  config.cursor_blink_rate = 600
  config.use_ime = true
  config.ime_preedit_rendering = 'Builtin'
  config.cell_width = 1.0
end

return M
