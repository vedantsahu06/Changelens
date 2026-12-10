import {

  useState,

  useEffect,

  useCallback

} from 'react';


import {

  checkRovoAvailability,

  openChangeLensAssistant

} from '../services/rovo.service';


export function useRovoAssistant() {

  const [availability, setAvailability] =
    useState({

      available: false,

      checking: true,

      reason: null,

      message: null

    });


  useEffect(() => {

    let active = true;


    async function initialize() {

      const result =
        await checkRovoAvailability();


      if (active) {

        setAvailability({

          ...result,

          checking: false

        });

      }

    }


    initialize();


    return () => {

      active = false;

    };

  }, []);


  const askAssistant = useCallback(
    async ({ question, issueKey }) => {

      if (!availability.available) {

        throw new Error(

          availability.message ||

          'ChangeLens Assistant is unavailable.'

        );

      }


      await openChangeLensAssistant({

        question,

        issueKey

      });

    },

    [
      availability.available,
      availability.message
    ]
  );


  return {

    assistantAvailable:
      availability.available,

    assistantChecking:
      availability.checking,

    assistantUnavailableReason:
      availability.reason,

    assistantMessage:
      availability.message,

    askAssistant

  };

}