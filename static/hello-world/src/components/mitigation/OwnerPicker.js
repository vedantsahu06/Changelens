import React, { useState, useEffect, useRef } from 'react';


/**
 * Picks the owner of a mitigation action from the people who can be
 * assigned on this issue (Jira's assignable-user search, run as the
 * current user). The suggested owner from the plan is offered first.
 */
export default function OwnerPicker({
  value,
  suggested = null,
  onChange,
  onSearch,
  disabled = false,
  label = 'Owner'
}) {

  const [open, setOpen] = useState(false);

  const [query, setQuery] = useState('');

  const [results, setResults] = useState([]);

  const [searching, setSearching] = useState(false);

  const latest = useRef(0);


  useEffect(() => {

    if (!open) return undefined;

    const request = ++latest.current;

    setSearching(true);

    const timer = setTimeout(async () => {
      const users = await onSearch(query);
      if (request === latest.current) {
        setResults(users);
        setSearching(false);
      }
    }, 250);

    return () => clearTimeout(timer);

  }, [open, query, onSearch]);


  function choose(owner) {

    onChange(owner);

    setOpen(false);

    setQuery('');

  }


  const options = [
    ...(suggested && suggested.accountId !== value?.accountId ? [{ ...suggested, hint: 'suggested' }] : []),
    ...results.filter(user => user.accountId !== value?.accountId && user.accountId !== suggested?.accountId)
  ];


  return (

    <div className="cl-owner-picker">

      <span className="cl-field-label">{label}</span>

      {!open && (

        <div className="cl-owner-current">

          <span className={value ? '' : 'cl-muted'}>
            {value ? value.displayName || 'Assigned' : 'Unassigned'}
          </span>

          {!disabled && (
            <button type="button" className="cl-link-button" onClick={() => setOpen(true)}>
              Change
            </button>
          )}

        </div>

      )}

      {open && (

        <div className="cl-owner-search">

          <input
            type="search"
            className="cl-input"
            placeholder="Search people"
            value={query}
            autoFocus
            aria-label="Search people who can be assigned"
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') setOpen(false);
            }}
          />

          <div className="cl-owner-results" role="listbox" aria-label="People">

            {searching && options.length === 0 && (
              <span className="cl-muted">Searching…</span>
            )}

            {!searching && options.length === 0 && (
              <span className="cl-muted">No one found who can be assigned here.</span>
            )}

            {options.map(user => (
              <button
                type="button"
                role="option"
                aria-selected="false"
                key={user.accountId}
                className="cl-owner-option"
                onClick={() => choose({ accountId: user.accountId, displayName: user.displayName })}
              >
                {user.displayName}
                {user.hint ? <em> · {user.hint}</em> : null}
              </button>
            ))}

            {value && (
              <button type="button" className="cl-owner-option cl-muted" onClick={() => choose(null)}>
                Unassign
              </button>
            )}

            <button type="button" className="cl-link-button" onClick={() => setOpen(false)}>
              Cancel
            </button>

          </div>

        </div>

      )}

    </div>

  );

}
