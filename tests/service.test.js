const request = require('supertest');
const app = require('../src/service');
const { DB } = require('../src/database/database.js');
const { StatusCodeError } = require('../src/endpointHelper.js');
const logger = require('../src/logger.js');
const { expectResponse } = require('../src/testUtils.js');

afterEach(() => {
  jest.restoreAllMocks();
});

// Pentest fix: the error handler used to send err.message for every error, so a
// raw MySQL or runtime error told an attacker about the schema and the code.
test('unexpected errors respond with a generic message', async () => {
  const rawMessage = "ER_PARSE_ERROR: You have an error in your SQL syntax near 'menu WHERE id='";
  jest.spyOn(DB, 'getMenu').mockRejectedValue(new Error(rawMessage));

  const res = await request(app).get('/api/order/menu');
  expectResponse(res, 500, { message: 'internal server error' });
  expect(res.text).not.toContain('ER_PARSE_ERROR');
});

test('unexpected errors keep their full details in the exception log', async () => {
  jest.spyOn(DB, 'getMenu').mockRejectedValue(new Error('connect ECONNREFUSED db.internal:3306'));

  await request(app).get('/api/order/menu');

  const exceptionLog = logger.sendLogToGrafana.mock.calls
    .map(([event]) => event.streams[0])
    .find((stream) => stream.stream.type === 'exception');
  expect(JSON.parse(exceptionLog.values[0][1])).toMatchObject({
    statusCode: 500,
    message: 'connect ECONNREFUSED db.internal:3306',
  });
});

test('a StatusCodeError with a 500 status keeps its own message', async () => {
  jest.spyOn(DB, 'getMenu').mockRejectedValue(new StatusCodeError('unable to load menu', 500));

  const res = await request(app).get('/api/order/menu');
  expectResponse(res, 500, { message: 'unable to load menu' });
});
