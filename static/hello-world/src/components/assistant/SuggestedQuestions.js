import React from 'react';


const QUESTIONS = [

  {
    id: 'blockers',

    category: 'Dependencies',

    question:
      'What is blocking this engineering change?',

    description:
      'Explore direct blocking dependencies.',

    module: 'M0'
  },

  {
    id: 'historical',

    category: 'Historical Knowledge',

    question:
      'Have similar engineering changes failed before?',

    description:
      'Review potentially relevant historical records.',

    module: 'M0'
  },

  {
    id: 'services',

    category: 'Infrastructure',

    question:
      'Which critical services are associated with this change?',

    description:
      'Explore connected services and infrastructure.',

    module: 'M0'
  },

  {
    id: 'development',

    category: 'Development',

    question:
      'What engineering work is still in progress?',

    description:
      'Review connected issues and pull requests.',

    module: 'M0'
  },

  {
    id: 'incidents',

    category: 'Operations',

    question:
      'Are there unresolved incidents related to this change?',

    description:
      'Review operational incidents and their status.',

    module: 'M0'
  },

  {
    id: 'remediation',

    category: 'Remediation',

    question:
      'What should we do before releasing this change, and why?',

    description:
      'Get prioritised mitigations and compare fix strategies.',

    module: 'M4'
  },

  {
    id: 'release',

    category: 'Release Readiness',

    question:
      'Is this change ready to release? What is still blocking it?',

    description:
      'Get the readiness verdict, the blockers and what clears them.',

    module: 'M5'
  },

  {
    id: 'knowledge',

    category: 'Knowledge Retention',

    question:
      'What verified outcomes can we reuse from earlier changes?',

    description:
      'Read retained verified outcomes and lessons that relate to this change.',

    module: 'S3'
  },

  {
    id: 'limitations',

    category: 'Evidence Quality',

    question:
      'What information is missing from the current analysis?',

    description:
      'Understand context coverage and limitations.',

    module: 'M0'
  }

];


export default function SuggestedQuestions({
  onSelect,
  disabled = false
}) {

  return (

    <section className="cl-suggested-questions">

      <h3>Suggested questions</h3>

      <div className="cl-question-list">

        {QUESTIONS.map(item => (

          <button

            key={item.id}

            type="button"

            className="cl-question-card"

            disabled={disabled}

            onClick={() =>
              onSelect(item.question)
            }

          >

            <span className="cl-question-content">

              <span className="cl-question-category">

                {item.category}

              </span>

              <strong>

                {item.question}

              </strong>

              <span className="cl-question-description">

                {item.description}

              </span>

            </span>


            <svg

              width="18"
              height="18"
              viewBox="0 0 24 24"

              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"

              strokeLinecap="round"
              strokeLinejoin="round"

              aria-hidden="true"

            >

              <path d="M7 17 17 7" />

              <path d="M7 7h10v10" />

            </svg>

          </button>

        ))}

      </div>

    </section>

  );

}