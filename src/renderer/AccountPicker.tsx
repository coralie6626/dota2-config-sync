import { useEffect, useMemo, useState } from 'react';
import type { Account } from '../shared/types';
import { CloudBadge } from './CloudBadge';

/** Picked account ids, dropping ones that disappeared or can't be written. */
export function usePickedAccounts(accounts: Account[]) {
  const byId = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const [targets, setTargets] = useState<Set<string>>(new Set());
  useEffect(() => {
    setTargets(
      (t) =>
        new Set(
          [...t].filter((id) => byId.has(id) && byId.get(id)!.cloud !== 'on'),
        ),
    );
  }, [byId]);
  return { byId, targets, setTargets };
}

interface Props {
  title: string;
  accounts: Account[];
  targets: Set<string>;
  setTargets: (fn: (t: Set<string>) => Set<string>) => void;
  disabled: boolean;
  children?: React.ReactNode;
}

/** Checkbox list of accounts to write into; Steam Cloud accounts can't be picked. */
export function AccountPicker({
  title,
  accounts,
  targets,
  setTargets,
  disabled,
  children,
}: Props) {
  const writable = accounts.filter((a) => a.cloud !== 'on');
  const allPicked =
    writable.length > 0 && writable.every((a) => targets.has(a.id));
  const toggle = (id: string) =>
    setTargets((t) => {
      const n = new Set(t);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <section className="card">
      <div className="diff-head">
        <h2>{title}</h2>
        <button
          className="small-btn"
          disabled={disabled || writable.length === 0}
          onClick={() =>
            setTargets(() =>
              allPicked ? new Set() : new Set(writable.map((a) => a.id)),
            )
          }
        >
          {allPicked ? 'Clear' : 'Pick all'}
        </button>
      </div>
      <ul className="guide-accounts">
        {accounts.map((a) => {
          const blocked = a.cloud === 'on';
          return (
            <li key={a.id}>
              <label
                className={blocked ? 'muted' : ''}
                title={blocked ? 'Steam Cloud is on for this account' : ''}
              >
                <input
                  type="checkbox"
                  checked={targets.has(a.id)}
                  disabled={blocked || disabled}
                  onChange={() => toggle(a.id)}
                />
                <span className="account-name">{a.name}</span>{' '}
                <span className="muted small">{a.id}</span>
              </label>
              <CloudBadge account={a} />
            </li>
          );
        })}
      </ul>
      {children}
    </section>
  );
}
