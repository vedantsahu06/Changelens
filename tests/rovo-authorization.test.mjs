import test from 'node:test';

import assert from 'node:assert/strict';

import {
  RovoAuthorizationService
} from '../src/rovo/services/authorization.service.js';


const AUTHENTICATED_CONTEXT = {
  principal: {
    accountId: 'test-account-123'
  }
};


function createResponse(status, body = {}) {

  return {

    status,

    ok: status >= 200 && status < 300,

    json: async () => body

  };

}


function createService(requestJira) {

  return new RovoAuthorizationService({
    requestJira
  });

}


test('Accepts a valid Jira issue key', () => {

  const service = createService();

  assert.equal(
    service.normalizeIssueKey('CL-1'),
    'CL-1'
  );

});


test('Normalizes lowercase Jira issue keys', () => {

  const service = createService();

  assert.equal(
    service.normalizeIssueKey('cl-25'),
    'CL-25'
  );

});


test('Trims surrounding whitespace', () => {

  const service = createService();

  assert.equal(
    service.normalizeIssueKey('  CL-1  '),
    'CL-1'
  );

});


test('Rejects invalid Jira issue keys', () => {

  const service = createService();

  const invalidKeys = [

    null,
    undefined,
    123,
    '',
    'CL',
    'CL-0',
    'CL--1',
    'CL-ABC',
    'CL 1',
    '-1',
    {},
    []

  ];

  for (const key of invalidKeys) {

    assert.equal(
      service.normalizeIssueKey(key),
      null
    );

  }

});


test('Rejects path traversal and URL injection', () => {

  const service = createService();

  const maliciousKeys = [

    '../CL-1',
    '../../rest/api/3/user',
    'CL-1?fields=*',
    'CL-1/../CL-2',
    'CL-1#fragment',
    'CL-1%2F',
    'https://example.com',
    'CL-1\nCL-2'

  ];

  for (const key of maliciousKeys) {

    assert.equal(
      service.normalizeIssueKey(key),
      null
    );

  }

});


test('Rejects requests without authenticated identity', async () => {

  let called = false;

  const service = createService(async () => {

    called = true;

    return createResponse(200);

  });


  const result =
    await service.authorizeIssue(
      'CL-1',
      {}
    );


  assert.equal(result.authorized, false);

  assert.equal(
    result.code,
    'AUTHENTICATION_REQUIRED'
  );

  assert.equal(called, false);

});


test('Rejects invalid issue keys before calling Jira', async () => {

  let called = false;

  const service = createService(async () => {

    called = true;

    return createResponse(200);

  });


  const result =
    await service.authorizeIssue(

      '../CL-1',

      AUTHENTICATED_CONTEXT

    );


  assert.equal(result.authorized, false);

  assert.equal(
    result.code,
    'INVALID_ISSUE_KEY'
  );

  assert.equal(called, false);

});


test('Authorizes an accessible Jira issue', async () => {

  const service = createService(async () =>

    createResponse(200, {

      id: '10001',

      key: 'CL-1'

    })

  );


  const result =
    await service.authorizeIssue(

      'CL-1',

      AUTHENTICATED_CONTEXT

    );


  assert.equal(result.authorized, true);

  assert.equal(
    result.accountId,
    'test-account-123'
  );

  assert.equal(result.issueKey, 'CL-1');

  assert.equal(result.issueId, '10001');

});


for (const status of [401, 403, 404]) {

  test(`Rejects Jira HTTP ${status}`, async () => {

    const service = createService(async () =>

      createResponse(status)

    );


    const result =
      await service.authorizeIssue(

        'CL-1',

        AUTHENTICATED_CONTEXT

      );


    assert.equal(result.authorized, false);

    assert.equal(
      result.code,
      'ISSUE_ACCESS_UNAVAILABLE'
    );

  });

}


test('Fails closed when Jira returns HTTP 500', async () => {

  const service = createService(async () =>

    createResponse(500)

  );


  const result =
    await service.authorizeIssue(

      'CL-1',

      AUTHENTICATED_CONTEXT

    );


  assert.equal(result.authorized, false);

  assert.equal(
    result.code,
    'AUTHORIZATION_CHECK_FAILED'
  );

});


test('Fails closed when the Jira request throws', async () => {

  const service = createService(async () => {

    throw new Error(
      'Simulated network failure'
    );

  });


  const result =
    await service.authorizeIssue(

      'CL-1',

      AUTHENTICATED_CONTEXT

    );


  assert.equal(result.authorized, false);

  assert.equal(
    result.code,
    'AUTHORIZATION_CHECK_FAILED'
  );

});


test('Does not expose internal API errors', async () => {

  const service = createService(async () => {

    throw new Error(
      'Sensitive internal diagnostic information'
    );

  });


  const result =
    await service.authorizeIssue(

      'CL-1',

      AUTHENTICATED_CONTEXT

    );


  assert.equal(

    JSON.stringify(result).includes(
      'Sensitive internal diagnostic information'
    ),

    false

  );

});