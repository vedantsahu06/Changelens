import React, { useState } from 'react';

import SuggestedQuestions from './SuggestedQuestions';

import '../../styles/assistant.css';


const MAX_QUESTION_LENGTH = 2000;


export default function AssistantTab({
  snapshot,
  onAsk,
  assistantAvailable = false,
  assistantChecking = false,
  assistantMessage = null,
  refreshing = false,
  stale = false
}) {

  const [question, setQuestion] =
    useState('');

  const [launching, setLaunching] =
    useState(false);

  const [error, setError] =
    useState(null);


  const issue = snapshot?.context?.jira?.issue;

  const hasContext = Boolean(issue?.key);


  const canAsk =

    assistantAvailable &&
    hasContext &&
    typeof onAsk === 'function' &&
    !launching &&
    !refreshing &&
    !stale;


  async function askQuestion(text) {

    const normalizedQuestion =
      text.trim();

    if (!canAsk || !normalizedQuestion) {
      return;
    }

    if (
      normalizedQuestion.length >
      MAX_QUESTION_LENGTH
    ) {

      setError(
        'Question exceeds the maximum allowed length.'
      );

      return;

    }


    setLaunching(true);

    setError(null);


    try {

      await onAsk({

        question: normalizedQuestion,

        issueKey: issue.key

      });

      setQuestion('');

    } catch (err) {

      setError(

        err?.message ||
        'Unable to open ChangeLens Assistant.'

      );

    } finally {

      setLaunching(false);

    }

  }


  function handleSubmit(event) {

    event.preventDefault();

    askQuestion(question);

  }


  return (

    <div className="cl-assistant-tab">


      {/* Assistant introduction */}

      <section className="cl-assistant-hero">

        <div className="cl-assistant-symbol">

          <svg

            width="32"
            height="32"
            viewBox="0 0 24 24"

            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"

            strokeLinecap="round"
            strokeLinejoin="round"

            aria-hidden="true"

          >

            <path d="M12 3 14.5 9.5 21 12 14.5 14.5 12 21 9.5 14.5 3 12 9.5 9.5Z" />

            <path d="M19 2v4" />

            <path d="M17 4h4" />

          </svg>

        </div>


        <h2>Ask ChangeLens</h2>


        <p>

          Understand dependencies, historical
          failures and engineering risks before
          making a change.

        </p>


        <div className="cl-assistant-context">

          <span

            className={

              `cl-assistant-status-dot ${
                hasContext && !stale
                  ? 'cl-assistant-status-ready'
                  : ''
              }`

            }

          />


          <span>

            {refreshing

              ? 'Refreshing engineering context'

              : stale

                ? 'Engineering context requires refresh'

                : hasContext

                  ? `Engineering context: ${issue.key}`

                  : 'Engineering context unavailable'

            }

          </span>

        </div>

      </section>


      {/* Availability */}

{!assistantAvailable && (

  <div className="cl-assistant-notice">

    <strong>

      {assistantChecking

        ? 'Checking Rovo availability'

        : 'Rovo unavailable'

      }

    </strong>

    <p>

      {assistantChecking

        ? 'Verifying Rovo availability on this Atlassian site.'

        : assistantMessage ||

          'ChangeLens Assistant is currently unavailable.'

      }

    </p>

  </div>

)}


      {/* Contextual suggestions */}

      <SuggestedQuestions

        onSelect={askQuestion}

        disabled={!canAsk}

      />


      {/* Custom question */}

      <form

        className="cl-assistant-form"

        onSubmit={handleSubmit}

      >

        <label htmlFor="cl-assistant-question">

          Ask your own question

        </label>


        <div className="cl-assistant-input-wrapper">

          <textarea

            id="cl-assistant-question"

            value={question}

            maxLength={MAX_QUESTION_LENGTH}

            rows={3}

            disabled={!canAsk}

            placeholder="Ask about this engineering change..."

            onChange={event =>
              setQuestion(event.target.value)
            }

          />


          <div className="cl-assistant-input-actions">

            <span className="cl-assistant-character-count">

              {question.length}/{MAX_QUESTION_LENGTH}

            </span>


            <button

              type="submit"

              className="cl-assistant-send"

              disabled={
                !canAsk ||
                !question.trim()
              }

            >

              {launching

                ? 'Opening...'

                : 'Ask Rovo'

              }

              <svg

                width="16"
                height="16"
                viewBox="0 0 24 24"

                fill="none"
                stroke="currentColor"
                strokeWidth="2"

                strokeLinecap="round"
                strokeLinejoin="round"

                aria-hidden="true"

              >

                <path d="M12 19V5" />

                <path d="m5 12 7-7 7 7" />

              </svg>

            </button>

          </div>

        </div>

      </form>


      {error && (

        <div

          className="cl-error-state"

          role="alert"

        >

          {error}

        </div>

      )}


      <footer className="cl-assistant-footer">

        <strong>

          Atlassian Rovo

        </strong>

        <span>

          Engineering evidence · Human-controlled decisions

        </span>

        <p>

          Conversations open in the native Rovo
          sidebar. AI-generated conclusions should
          be reviewed against their supporting evidence.

        </p>

      </footer>


    </div>

  );

}