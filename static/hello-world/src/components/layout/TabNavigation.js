import React from 'react';

const TABS = [
  {
    id: 'overview',
    label: 'Overview'
  },
  {
    id: 'graph',
    label: 'Graph'
  },
  {
    id: 'assistant',
    label: 'Assistant'
  },
  {
    id: 'evidence',
    label: 'Evidence'
  }
];

export default function TabNavigation({
  activeTab,
  onTabChange,
  counts = {}
}) {

  function handleKeyDown(event, index) {

    let nextIndex;

    switch (event.key) {

      case 'ArrowRight':
        nextIndex = (index + 1) % TABS.length;
        break;

      case 'ArrowLeft':
        nextIndex =
          (index - 1 + TABS.length) % TABS.length;
        break;

      case 'Home':
        nextIndex = 0;
        break;

      case 'End':
        nextIndex = TABS.length - 1;
        break;

      default:
        return;
    }

    event.preventDefault();

    const nextTab = TABS[nextIndex];

    onTabChange(nextTab.id);

    document
      .getElementById(`cl-tab-${nextTab.id}`)
      ?.focus();
  }

  return (

    <nav
      className="cl-tab-navigation"
      role="tablist"
      aria-label="ChangeLens navigation"
    >

      {TABS.map((tab, index) => (

        <button
          key={tab.id}
          id={`cl-tab-${tab.id}`}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          aria-controls={`cl-panel-${tab.id}`}
          tabIndex={activeTab === tab.id ? 0 : -1}

          className={
            `cl-tab ${
              activeTab === tab.id
                ? 'cl-tab-active'
                : ''
            }`
          }

          onClick={() => onTabChange(tab.id)}

          onKeyDown={event =>
            handleKeyDown(event, index)
          }
        >

          {tab.label}

          {counts[tab.id] > 0 && (
            <span className="cl-tab-badge">
              {counts[tab.id] > 99 ? '99+' : counts[tab.id]}
            </span>
          )}

        </button>

      ))}

    </nav>

  );
}