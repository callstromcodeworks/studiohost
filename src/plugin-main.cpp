/*
Studio Host for OBS
Copyright (C) 2026 Callstrom Code Works

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>
*/

#include <obs-module.h>
#include <plugin-support.h>

#include <cstring>

#include "guest-mixer.hpp"
#include "obs-feed.hpp"
#include "studio-controller.hpp"
#include "studio-sources.hpp"

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE(PLUGIN_NAME, "en-US")

static studiohost::StudioController *controller = nullptr;

MODULE_EXPORT const char *obs_module_description(void)
{
	return obs_module_text("Description");
}

/** True if OBS has already loaded another copy of this plugin from a different folder. */
static bool other_copy_loaded()
{
	bool found = false;
	obs_enum_modules(
		[](void *param, obs_module_t *module) {
			if (module == obs_current_module())
				return;
			const char *file = obs_get_module_file_name(module);
			const char *own = obs_get_module_file_name(obs_current_module());
			if (file && own && strcmp(file, own) == 0)
				*static_cast<bool *>(param) = true;
		},
		&found);
	return found;
}

bool obs_module_load(void)
{
	// OBS 32 and older load every copy they find, and two would fight over the dock and the server.
	// That happens on Windows when a copy from an older zip is left in the OBS program folder.
	if (other_copy_loaded()) {
		obs_log(LOG_WARNING,
			"not loading %s: another copy of Studio Host is already loaded. Delete the older one.",
			obs_get_module_binary_path(obs_current_module()));
		return false;
	}
	studiohost::register_sources();
	studiohost::register_feed_output();
	studiohost::register_guest_strip_source();
	controller = new studiohost::StudioController();
	obs_log(LOG_INFO, "plugin loaded successfully (version %s)", PLUGIN_VERSION);
	return true;
}

void obs_module_unload(void)
{
	delete controller;
	controller = nullptr;
	obs_log(LOG_INFO, "plugin unloaded");
}
