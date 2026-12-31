// Builds a "D2PT Meta" hero grid from Dota2ProTracker's meta table (the per-position
// D2PT ratings its /meta page shows, for a period such as the current patch or the
// last 8 days) and merges it into an account's hero_grid_config.json.

import type { MetaHero, MetaOptions, MetaPeriod, MetaPreview, MetaRole } from '../shared/types';

export const D2PT = 'https://dota2protracker.com';
export const META_CONFIG_NAME = 'D2PT Meta';
export const HERO_GRID_FILE = 'remote/cfg/hero_grid_config.json';
const CACHE_MS = 30 * 60 * 1000;
const MMR = '7000';

const ROLES: Array<{ position: MetaRole['position']; label: string }> = [
  { position: 1, label: 'Carry' },
  { position: 2, label: 'Mid' },
  { position: 3, label: 'Offlane' },
  { position: 4, label: 'Soft Support' },
  { position: 5, label: 'Hard Support' },
];

export const PER_ROLE_CHOICES = [10, 15, 20] as const;
/** D2PT's period values: "patch" (the current patch) or a number of days. */
const PERIOD_RE = /^(patch|\d{1,3})$/;
export const DEFAULT_META_OPTIONS: MetaOptions = { perRole: 15, minMatches: 100, period: 'patch' };

export interface PositionStat {
  matches: number;
  winrate: number;
  /** D2PT rating, 0-100. */
  rating: number;
  tier: string | null;
}

export interface HeroStat {
  heroId: number;
  name: string;
  /** Only the positions D2PT has a rating for. */
  positions: Partial<Record<MetaRole['position'], PositionStat>>;
}

export interface MetaStats {
  stats: HeroStat[];
  fetchedAt: number;
  /** The patch D2PT's "patch" period covers, e.g. "7.42a". */
  patch: string | null;
}

export type FetchFn = (url: string, init: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: `${D2PT}/meta`,
  Accept: 'application/json',
};

const num = (x: unknown): number | null => {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** The request the /meta page makes for one position's table. */
export function sectionUrl(period: MetaPeriod, position: MetaRole['position']): string {
  const q = new URLSearchParams({
    section: 'meta',
    meta_period: period,
    meta_position: `pos ${position}`,
    meta_mmr: MMR,
  });
  return `${D2PT}/meta/api/section?${q}`;
}

export interface SectionRow {
  heroId: number;
  name: string;
  stat: PositionStat;
}

/** Rows of one position's meta table. Rows without a usable rating are skipped. */
export function parseSection(payload: unknown): { patch: string | null; rows: SectionRow[] } {
  const p = payload as { meta?: unknown; patch?: unknown } | null;
  if (!p || typeof p !== 'object' || !Array.isArray(p.meta)) {
    throw new Error('Dota2ProTracker sent an unexpected answer (no meta table).');
  }
  const rows: SectionRow[] = [];
  const seen = new Set<number>();
  for (const row of p.meta) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const heroId = num(r.hero_id);
    const rating = num(r.d2pt_rating) ?? num(r.meta_score);
    if (heroId === null || !Number.isInteger(heroId) || heroId <= 0 || seen.has(heroId)) continue;
    if (rating === null || rating < 0 || rating > 100) continue;
    seen.add(heroId);
    const matches = num(r.matches) ?? 0;
    const wins = num(r.wins);
    rows.push({
      heroId,
      name: typeof r.hero_name === 'string' ? r.hero_name : `Hero ${heroId}`,
      stat: {
        matches,
        winrate: num(r.win_rate) ?? (wins !== null && matches > 0 ? wins / matches : 0),
        rating,
        tier: typeof r.tier === 'string' ? r.tier : null,
      },
    });
  }
  return { patch: typeof p.patch === 'string' && p.patch.trim() ? p.patch.trim() : null, rows };
}

/** Fetches the five position tables of a period, keeping each period's answer for 30 minutes. */
export class MetaSource {
  private cached = new Map<MetaPeriod, MetaStats>();

  constructor(
    private readonly fetchFn: FetchFn,
    private readonly now: () => number = Date.now,
  ) {}

  async stats(period: MetaPeriod): Promise<MetaStats> {
    const hit = this.cached.get(period);
    if (hit && this.now() - hit.fetchedAt < CACHE_MS) return hit;

    const heroes = new Map<number, HeroStat>();
    let patch: string | null = null;
    for (const { position } of ROLES) {
      const section = parseSection(await this.getJson(sectionUrl(period, position)));
      patch ??= section.patch;
      for (const { heroId, name, stat } of section.rows) {
        const h = heroes.get(heroId) ?? { heroId, name, positions: {} };
        h.positions[position] = stat;
        heroes.set(heroId, h);
      }
    }
    if (heroes.size === 0) throw new Error('Dota2ProTracker sent no rated heroes for this period.');
    const result: MetaStats = { stats: [...heroes.values()], fetchedAt: this.now(), patch };
    this.cached.set(period, result);
    return result;
  }

  private async getJson(url: string): Promise<unknown> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.fetchFn(url, { headers: HEADERS });
    } catch (e) {
      throw new Error(`Couldn't reach dota2protracker.com: ${(e as Error).message}`);
    }
    if (res.status === 403) {
      throw new Error(
        'dota2protracker.com refused the request (403). It blocks most VPN and datacenter IPs: try from a normal home connection, or later.',
      );
    }
    if (!res.ok) throw new Error(`dota2protracker.com answered ${res.status}.`);
    try {
      return JSON.parse(await res.text());
    } catch {
      throw new Error('Dota2ProTracker sent something that is not JSON (maybe a Cloudflare check page).');
    }
  }
}

/** The periods to offer: D2PT's current patch (named as D2PT names it) and the last 8 days. */
export function periodChoices(patch: string | null): Array<{ value: MetaPeriod; label: string }> {
  return [
    { value: 'patch', label: patch ? `Patch ${patch}` : 'Current patch' },
    { value: '8', label: 'Last 8 days' },
  ];
}

export function normalizeOptions(o: unknown): MetaOptions {
  const x = (o && typeof o === 'object' ? o : {}) as Partial<Record<keyof MetaOptions, unknown>>;
  const perRole = (PER_ROLE_CHOICES as readonly unknown[]).includes(x.perRole)
    ? (x.perRole as number)
    : DEFAULT_META_OPTIONS.perRole;
  const min = num(x.minMatches);
  const minMatches = min !== null && min >= 0 && min <= 100_000 ? Math.floor(min) : DEFAULT_META_OPTIONS.minMatches;
  const period = typeof x.period === 'string' && PERIOD_RE.test(x.period) ? x.period : DEFAULT_META_OPTIONS.period;
  return { perRole, minMatches, period };
}

/** Top heroes of each position by D2PT rating (win rate breaks ties), skipping small samples. */
export function rankRoles(stats: HeroStat[], options: MetaOptions): MetaRole[] {
  return ROLES.map(({ position, label }) => {
    const heroes: MetaHero[] = stats
      .flatMap((h) => {
        const s = h.positions[position];
        return s && s.matches >= options.minMatches ? [{ h, s }] : [];
      })
      .sort((a, b) => b.s.rating - a.s.rating || b.s.winrate - a.s.winrate || a.h.heroId - b.h.heroId)
      .slice(0, options.perRole)
      .map(({ h, s }) => ({
        heroId: h.heroId,
        name: h.name,
        matches: s.matches,
        winrate: s.winrate,
        rating: s.rating,
        tier: s.tier,
      }));
    return { position, label, heroes };
  });
}

export function buildPreview(data: MetaStats, options: MetaOptions): MetaPreview {
  return {
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    options,
    patch: data.patch,
    periods: periodChoices(data.patch),
    roles: rankRoles(data.stats, options),
  };
}

// Grid layout: one full-width row per role. In Dota's grid space a hero portrait
// is ~56 units wide, so 20 heroes fill the ~1180-unit-wide canvas.
const GRID_WIDTH = 1180;
const ROW_HEIGHT = 112;
const ROW_GAP = 12;

export interface HeroGridCategory {
  category_name: string;
  x_position: number;
  y_position: number;
  width: number;
  height: number;
  hero_ids: number[];
}

export interface HeroGridConfig {
  config_name: string;
  categories: HeroGridCategory[];
}

export function metaGridConfig(roles: MetaRole[]): HeroGridConfig {
  return {
    config_name: META_CONFIG_NAME,
    categories: roles.map((r, i) => ({
      category_name: `${r.label} (pos ${r.position})`,
      x_position: 0,
      y_position: i * (ROW_HEIGHT + ROW_GAP),
      width: GRID_WIDTH,
      height: ROW_HEIGHT,
      hero_ids: r.heroes.map((h) => h.heroId),
    })),
  };
}

/**
 * Add the meta config to an account's hero_grid_config.json, replacing an
 * earlier "D2PT Meta" config. The player's other configs are kept as they are.
 */
export function mergeMetaGrid(existing: Buffer | null, config: HeroGridConfig): Buffer {
  let doc: { version?: unknown; configs?: unknown; [k: string]: unknown } = { version: 3, configs: [] };
  if (existing && existing.toString('utf8').trim()) {
    try {
      doc = JSON.parse(existing.toString('utf8').replace(/^﻿/, ''));
    } catch {
      throw new Error("This account's hero_grid_config.json isn't valid JSON, so it was left alone.");
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new Error("This account's hero_grid_config.json has an unexpected layout, so it was left alone.");
    }
  }
  const configs = Array.isArray(doc.configs) ? doc.configs : [];
  const at = configs.findIndex(
    (c) => !!c && typeof c === 'object' && (c as { config_name?: unknown }).config_name === META_CONFIG_NAME,
  );
  const next = at >= 0 ? configs.map((c, i) => (i === at ? config : c)) : [...configs, config];
  return Buffer.from(dotaJson({ ...doc, version: doc.version ?? 3, configs: next }), 'utf8');
}

/** Grid geometry Dota stores as floats ("0.000000", "610.434814"). */
const FLOAT_KEYS = new Set(['x_position', 'y_position', 'width', 'height']);

/**
 * JSON in the layout Dota writes hero_grid_config.json with: tab indents, an object
 * or array value opening on its own line under its key, geometry as floats with six
 * decimals, and no newline at the end. Dota's reader doesn't take every valid JSON.
 */
export function dotaJson(value: unknown): string {
  const write = (v: unknown, depth: number, key: string | null): string => {
    const pad = '\t'.repeat(depth);
    if (Array.isArray(v)) {
      if (v.length === 0) return `[\n${pad}]`;
      return `[\n${v.map((x) => `${pad}\t${write(x, depth + 1, null)}`).join(',\n')}\n${pad}]`;
    }
    if (v && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
      if (entries.length === 0) return `{\n${pad}}`;
      const lines = entries.map(([k, x]) => {
        const inner = write(x, depth + 1, k);
        const nested = x !== null && typeof x === 'object';
        return `${pad}\t${JSON.stringify(k)}:${nested ? `\n${pad}\t` : ' '}${inner}`;
      });
      return `{\n${lines.join(',\n')}\n${pad}}`;
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return '0';
      return key !== null && FLOAT_KEYS.has(key) ? v.toFixed(6) : String(v);
    }
    return JSON.stringify(v ?? null);
  };
  return write(value, 0, null);
}
