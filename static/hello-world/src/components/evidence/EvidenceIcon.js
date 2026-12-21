import React from 'react';

const ICON_PATHS = {

  engineering: (
    <>
      <circle cx="6" cy="6" r="2" />
      <circle cx="18" cy="18" r="2" />
      <path d="M6 8v10h10" />
      <path d="M18 4v8" />
      <path d="m14 8 4-4 4 4" />
    </>
  ),

  operational: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6" />
      <path d="M12 17h.01" />
    </>
  ),

  infrastructure: (
    <>
      <rect x="3" y="3" width="18" height="7" rx="2" />
      <rect x="3" y="14" width="18" height="7" rx="2" />
      <path d="M7 6.5h.01" />
      <path d="M7 17.5h.01" />
    </>
  ),

  development: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="5" r="2" />
      <path d="M6 7v10" />
      <path d="M18 7v4a7 7 0 0 1-7 7" />
    </>
  ),

  documentation: (
    <>
      <path d="M13 3H5v18h14V9z" />
      <path d="M13 3v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h6" />
    </>
  ),

  historical: (
    <>
      <path d="M3 3v6h6" />
      <path d="M3 9a9 9 0 1 1 2 9" />
      <path d="M12 7v5l3 2" />
    </>
  ),

  // Shield with a check mark: mitigation plan (M4).
  remediation: (
    <>
      <path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </>
  ),

  // Checklist: mitigation tracking (S1).
  mitigation: (
    <>
      <path d="M9 6h11" />
      <path d="M9 12h11" />
      <path d="M9 18h11" />
      <path d="m3.5 6 1.5 1.5L7.5 5" />
      <path d="m3.5 12 1.5 1.5L7.5 11" />
      <circle cx="5" cy="18" r="1.2" />
    </>
  ),

  // Magnifier with a check mark: verification (S2).
  verification: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
      <path d="m7.5 10.5 2 2 3.5-4" />
    </>
  ),

  // Bookmark with a check: retained verified knowledge (S3).
  knowledge: (
    <>
      <path d="M6 3h12v18l-6-4-6 4z" />
      <path d="m9 9 2 2 4-4" />
    </>
  ),

  // Gauge: release readiness (M5).
  release: (
    <>
      <path d="M4 17a8 8 0 1 1 16 0" />
      <path d="m12 17 4-5" />
      <circle cx="12" cy="17" r="1.5" fill="currentColor" />
    </>
  ),

  code: (
    <>
      <path d="m8 7-5 5 5 5" />
      <path d="m16 7 5 5-5 5" />
      <path d="m14 4-4 16" />
    </>
  ),

  diagnostics: (
    <>
      <path d="M3 6h18" />
      <path d="M3 12h18" />
      <path d="M3 18h18" />
      <circle cx="8" cy="6" r="2" fill="currentColor" />
      <circle cx="16" cy="12" r="2" fill="currentColor" />
      <circle cx="10" cy="18" r="2" fill="currentColor" />
    </>
  )

};


export default function EvidenceIcon({ type }) {

  return (

    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >

      {ICON_PATHS[type] || ICON_PATHS.documentation}

    </svg>

  );

}