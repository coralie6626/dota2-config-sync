# Dota 2 Config Sync

Windows desktop app (Electron + TypeScript + React) that copies Dota 2 hotkeys and settings
between the Steam accounts on one PC, with a key-by-key diff and a backup before every write.

## Commands

```bash
npm start          # run in development
npm test           # unit tests (fake Steam folder, never touches the real one)
npm run typecheck
npm run make       # Squirrel installer -> out/make/squirrel.windows/x64/Dota2ConfigSync-Setup.exe
```

Development runs only: set `D2CS_STEAM_PATH` to a copy of a Steam folder and `D2CS_DATA_DIR`
to a scratch folder to try pushes safely. The packaged app ignores both.

## Layout

- `src/main.ts`: window, security settings, IPC handlers (`listAccounts`, `getDiff`, `push`, `restore`)
- `src/preload.ts`: the four-function bridge to the UI
- `src/main/core.ts`: accounts, change detection, push, restore (no Electron imports, so it's testable)
- `src/main/categories.ts`: which files each category copies; account-bound convars kept on the target
- `src/main/kv.ts`, `diff.ts`: text and binary KeyValues parsers, flatten and key-by-key diff
- `src/main/steam.ts`: Steam path, account discovery, persona names, Steam Cloud status, Dota process check
- `src/main/guides.ts`: runs the d2pt-guides Python tool and reads the guides it generates
- `src/main/meta.ts`: fetches D2PT's per-position hero stats and builds the "D2PT Meta" hero grid
- `src/main/backups.ts`: zip backups in `%APPDATA%\Dota 2 Config Sync\backups\<timestamp>\<account>\`
- `src/renderer/`: React UI

## Behavior notes

- Pushes are blocked while `dota2.exe` runs and for accounts with Steam Cloud on.
- Files are copied byte for byte, except convars files: account-bound convars (`name`, counters,
  "seen"/"acknowledged" markers, timestamps) keep the target's own values.
  See `ACCOUNT_BOUND_CONVARS` in `src/main/categories.ts`.
- Both `remote/` and `local/cfg/` copies are written. If the source has only one, it fills both.
- Files only on the target (e.g. extra guides) are left alone.
- "Changed since last check" compares with the snapshot saved the last time the app read the accounts.

## D2PT guides (Guides tab)

Imports in-game guides for every hero and position from Dota2ProTracker's most played builds,
using [d2pt-guides](https://github.com/Darktex/d2pt-guides). The tool isn't bundled: install
Python 3.10+ and then:

```bash
pip install git+https://github.com/Darktex/d2pt-guides
```

- The app looks for `py -3` and then `python`, and runs `python -m d2pt_guides --all-heroes` into a temp folder
  (about 8 minutes for ~400 guides; the tool caches D2PT's answers for 30 minutes).
- The guides go into `remote/guides/` of each picked account, with the usual backup, Dota check and Steam Cloud check.
- "Remove older D2PT guides" deletes only guides whose title starts with `D2PT ` for the same heroes. Re-imports
  overwrite the same file names, so players who follow a guide keep following it.
- dota2protracker.com blocks most VPN and datacenter IPs (403). Start Dota 2 after an import.

## D2PT meta hero grid (Meta grid tab)

Adds a hero grid config named **D2PT Meta** with one row per role (Carry, Mid, Offlane, Soft Support,
Hard Support), holding the top 10, 15 or 20 heroes of that role by Dota2ProTracker's rating for the
picked period. Heroes with fewer than the picked number of matches in the role are left out. Needs no Python.

- Periods: D2PT's current patch (labelled with the patch name D2PT reports, e.g. "Patch 7.42a") and the
  last 8 days. They're the `meta_period` values `patch` and `8` that dota2protracker.com/meta uses, so a
  new patch shows up on its own. Add more in `periodChoices` in `src/main/meta.ts`.
- Data: the same table the /meta page shows, one request per position to
  `/meta/api/section?section=meta&meta_period=<period>&meta_position=pos+<n>&meta_mmr=7000`,
  kept for 30 minutes per period. It goes through Electron's network stack in its own in-memory
  session (Node's built-in fetch gets a 403 from Cloudflare).
- Writes `remote/cfg/hero_grid_config.json` in the exact layout Dota writes it (floats with six decimals),
  with the usual backup, Dota check and Steam Cloud check. The player's other grid configs are kept;
  re-importing replaces only the D2PT Meta config. A file that isn't valid JSON is left alone and reported.
- Dota only loads files Steam lists for the account in `570/remotecache.vdf`. An account where Dota never
  saved a hero grid has no entry for it, so a grid written there doesn't show in game.
