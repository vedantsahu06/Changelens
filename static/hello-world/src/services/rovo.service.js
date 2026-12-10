import { rovo } from '@forge/bridge';


const AGENT_KEY = 'changelens-agent';

const AGENT_NAME = 'ChangeLens';

const MAX_QUESTION_LENGTH = 2000;


export async function checkRovoAvailability() {

  if (

    typeof rovo?.isEnabled !== 'function' ||

    typeof rovo?.open !== 'function'

  ) {

    return {

      available: false,

      reason: 'BRIDGE_UNAVAILABLE',

      message:
        'The installed Forge Bridge does not expose the required Rovo APIs.'

    };

  }


  try {

    const enabled =
      await rovo.isEnabled();


    return {

      available: enabled === true,

      reason: enabled === true
        ? null
        : 'ROVO_DISABLED',

      message: enabled === true
        ? null
        : 'Rovo is not enabled on this Atlassian site.'

    };


  } catch {

    return {

      available: false,

      reason: 'AVAILABILITY_CHECK_FAILED',

      message:
        'Unable to verify Rovo availability.'

    };

  }

}


export async function openChangeLensAssistant({

  question,

  issueKey

}) {

  if (typeof question !== 'string') {

    throw new Error(
      'A valid question is required.'
    );

  }


  const normalizedQuestion =
    question.trim();


  if (!normalizedQuestion) {

    throw new Error(
      'Enter a question before opening Rovo.'
    );

  }


  if (
    normalizedQuestion.length >
    MAX_QUESTION_LENGTH
  ) {

    throw new Error(
      'The question exceeds the allowed length.'
    );

  }


  const normalizedIssueKey =
    typeof issueKey === 'string'

      ? issueKey.trim().toUpperCase()

      : '';


  if (
    !/^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/
      .test(normalizedIssueKey)
  ) {

    throw new Error(
      'A valid Jira issue context is required.'
    );

  }


  const availability =
    await checkRovoAvailability();


  if (!availability.available) {

    throw new Error(
      availability.message
    );

  }


  const prompt = [

    `Current Jira issue: ${normalizedIssueKey}`,

    'Use the registered ChangeLens context discovery action to retrieve authorized engineering evidence for this issue.',

    'Distinguish verified evidence, potential relationships and unavailable information.',

    'User question:',

    normalizedQuestion

  ].join('\n\n');


  await rovo.open({

    type: 'forge',

    agentName: AGENT_NAME,

    agentKey: AGENT_KEY,

    prompt

  });

}