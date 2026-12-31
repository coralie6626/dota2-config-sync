import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppState,
  MetaOptions,
  MetaPreview,
  WriteResult,
} from '../shared/types';
import { api, errorText, formatDate } from './api';
import { Confirm } from './Confirm';
import { AccountPicker, usePickedAccounts } from './AccountPicker';

interface Props {
  state: AppState;
  onChanged: () => Promise<void>;
}

const PER_ROLE = [10, 15, 20];
const MIN_MATCHES = [50, 100, 250, 500];
/** Shown until D2PT says which patch "patch" means. */
const DEFAULT_PERIODS: MetaPreview['periods'] = [
  { value: 'patch', label: 'Current patch' },
  { value: '8', label: 'Last 8 days' },
];

export function MetaGridView({ state, onChanged }: Props) {
  const { accounts } = state;
  const { byId, targets, setTargets } = usePickedAccounts(accounts);

  const [options, setOptions] = useState<MetaOptions>({
    perRole: 15,
    minMatches: 100,
    period: 'patch',
  });
  const [preview, setPreview] = useState<MetaPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WriteResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [periods, setPeriods] = useState(DEFAULT_PERIODS);
  // Only the latest request may update the preview when options change quickly.
  const request = useRef(0);

  const load = useCallback(async (o: MetaOptions) => {
    const id = ++request.current;
    setLoading(true);
    setLoadError(null);
    try {
      const p = await api.fetchMeta(o);
      if (id !== request.current) return;
      setPreview(p);
      setPeriods(p.periods);
    } catch (e) {
      if (id === request.current) setLoadError(errorText(e));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  // D2PT's answer is cached for 30 minutes in the main process, so changing options is instant.
  useEffect(() => {
    void load(options);
  }, [load, options]);

  const empty = !!preview && preview.roles.every((r) => r.heroes.length === 0);
  const blocker = !preview
    ? loading
      ? 'Loading Dota2ProTracker stats…'
      : 'Load the stats first.'
    : empty
      ? 'No hero meets these settings.'
      : state.dotaRunning
        ? 'Close Dota 2 to change hero grids.'
        : targets.size === 0
          ? 'Pick one or more accounts.'
          : null;

  const doImport = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.importMetaGrid([...targets], options));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      await onChanged();
    }
  };

  return (
    <div className="sync">
      <section className="card">
        <div className="diff-head">
          <h2>D2PT meta hero grid</h2>
          <button
            className="small-btn"
            disabled={loading || busy}
            onClick={() => void load(options)}
          >
            {loading ? 'Loading…' : 'Reload'}
          </button>
        </div>
        <p>
          Adds a <strong>D2PT Meta</strong> hero grid with the top heroes of
          each role, ranked by the rating on{' '}
          <a
            href="https://dota2protracker.com"
            target="_blank"
            rel="noreferrer"
          >
            Dota2ProTracker
          </a>{' '}
          (7000+ MMR pubs) for the period you pick. Your other hero grids are kept;
          importing again replaces only the D2PT Meta grid.
        </p>
        <div className="meta-options">
          <label>
            Period{' '}
            <select
              value={options.period}
              disabled={busy}
              onChange={(e) =>
                setOptions((o) => ({ ...o, period: e.target.value }))
              }
            >
              {periods.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Heroes per role{' '}
            <select
              value={options.perRole}
              disabled={busy}
              onChange={(e) =>
                setOptions((o) => ({ ...o, perRole: Number(e.target.value) }))
              }
            >
              {PER_ROLE.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            At least{' '}
            <select
              value={options.minMatches}
              disabled={busy}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  minMatches: Number(e.target.value),
                }))
              }
            >
              {MIN_MATCHES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>{' '}
            matches in the role
          </label>
          {preview && (
            <span className="muted small">
              {periods.find((p) => p.value === preview.options.period)?.label}{' '}
              · fetched {formatDate(preview.fetchedAt)}
            </span>
          )}
        </div>
        {loadError && <div className="error">{loadError}</div>}
        {preview && (
          <div className={loading ? 'meta-roles stale' : 'meta-roles'}>
            {preview.roles.map((r) => (
              <div key={r.position} className="meta-role">
                <h3>
                  {r.label} <span className="muted small">pos {r.position}</span>
                  <span className="muted small meta-col">D2PT rating</span>
                </h3>
                {r.heroes.length === 0 ? (
                  <div className="muted small">No heroes</div>
                ) : (
                  <ol>
                    {r.heroes.map((h) => (
                      <li
                        key={h.heroId}
                        title={`D2PT rating ${h.rating.toFixed(1)} · ${(h.winrate * 100).toFixed(1)}% win rate · ${h.matches} matches`}
                      >
                        <span>{h.name}</span>
                        <span className="muted small">
                          {h.rating.toFixed(1)}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <AccountPicker
        title="Add to"
        accounts={accounts}
        targets={targets}
        setTargets={setTargets}
        disabled={busy}
      />

      <div className="pushbar">
        <div className="pushbar-text">
          {result ? (
            <MetaResultView result={result} names={byId} />
          ) : error ? (
            <span className="error">{error}</span>
          ) : busy ? (
            <span className="muted">Writing…</span>
          ) : blocker ? (
            <span className="muted">{blocker}</span>
          ) : (
            <span>
              Add the D2PT Meta grid to{' '}
              <strong>
                {[...targets].map((t) => byId.get(t)?.name).join(', ')}
              </strong>
            </span>
          )}
        </div>
        {(result || error) && !busy && (
          <button
            className="small-btn"
            onClick={() => {
              setResult(null);
              setError(null);
            }}
          >
            Dismiss
          </button>
        )}
        <button
          className="primary"
          disabled={!!blocker || busy || loading}
          onClick={() => setConfirming(true)}
        >
          {busy ? 'Writing…' : 'Add hero grid'}
        </button>
      </div>

      {confirming && (
        <Confirm
          title="Add the D2PT Meta hero grid?"
          confirmLabel="Add"
          onCancel={() => setConfirming(false)}
          onConfirm={() => void doImport()}
        >
          <p>Add or replace the D2PT Meta grid in:</p>
          <ul>
            {[...targets].map((t) => (
              <li key={t}>
                <strong>{byId.get(t)?.name}</strong>
              </li>
            ))}
          </ul>
          <p className="muted small">
            Other hero grids in these accounts stay as they are. Each account's
            hero_grid_config.json is zipped to a backup first. You can restore
            it from the Backups tab.
          </p>
        </Confirm>
      )}
    </div>
  );
}

function MetaResultView({
  result,
  names,
}: {
  result: WriteResult;
  names: Map<string, { name: string }>;
}) {
  if (result.error) return <span className="error">{result.error}</span>;
  return (
    <span>
      {result.results.map((r) => (
        <span key={r.accountId} className={r.ok ? 'ok' : 'error'}>
          {names.get(r.accountId)?.name ?? r.accountId}:{' '}
          {r.ok ? 'added' : `${r.error}${r.rolledBack ? ' (rolled back)' : ''}`}
          {'  '}
        </span>
      ))}
      {result.ok && (
        <span className="muted">Start Dota 2 to see it in the hero grid.</span>
      )}
    </span>
  );
}
