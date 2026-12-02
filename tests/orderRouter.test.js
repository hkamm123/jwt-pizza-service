const request = require('supertest');
const app = require('../src/service');
const { DB } = require('../src/database/database.js');
const logger = require('../src/logger.js');
const { randomName, createAdminUser, registerDiner, loginUser, expectResponse, createOrder, mockFactory } = require('../src/testUtils.js');

let adminAuthToken;
let menuItem;
let franchise;
let store;

beforeAll(async () => {
  const adminUser = await createAdminUser();
  adminAuthToken = await loginUser(adminUser);

  menuItem = await DB.addMenuItem({
    title: 'Test Pie ' + randomName(),
    description: 'A pizza made for testing',
    image: 'pizza1.png',
    price: 0.0042,
  });
  franchise = await DB.createFranchise({ name: 'franchise ' + randomName(), admins: [{ email: adminUser.email }] });
  store = await DB.createStore(franchise.id, { name: 'store ' + randomName() });
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('get menu', async () => {
  const menuRes = await request(app).get('/api/order/menu');
  expect(menuRes.status).toBe(200);
  expect(menuRes.body).toContainEqual(menuItem);
});

test('get menu is public even with a bad token', async () => {
  const menuRes = await request(app)
    .get('/api/order/menu')
    .set('Authorization', 'Bearer not.a.realtoken');
  expect(menuRes.status).toBe(200);
  expect(menuRes.body).toContainEqual(menuItem);
});

test('add menu item', async () => {
  const newItem = { title: 'Student ' + randomName(), description: 'No topping, no sauce, just carbs', image: 'pizza9.png', price: 0.0001 };
  const addRes = await addMenuItem(adminAuthToken, newItem);
  expect(addRes.status).toBe(200);
  expect(addRes.body).toContainEqual({ ...newItem, id: expect.any(Number) });
});

test('add menu item responds 403 when not admin', async () => {
  const { token } = await registerDiner();
  const newItem = { title: 'Sneaky ' + randomName(), description: 'Should not exist', image: 'pizza9.png', price: 0.0001 };

  const addRes = await addMenuItem(token, newItem);
  expectResponse(addRes, 403, { message: 'unable to add menu item' });

  const menuRes = await request(app).get('/api/order/menu');
  expect(menuRes.body.map((item) => item.title)).not.toContain(newItem.title);
});

test('get orders', async () => {
  const { user, token } = await registerDiner();
  const orderItem = { menuId: menuItem.id, description: menuItem.title, price: menuItem.price };
  const order = await DB.addDinerOrder(user, { franchiseId: franchise.id, storeId: store.id, items: [orderItem] });

  const ordersRes = await getOrders(token);
  expectResponse(ordersRes, 200, {
    dinerId: user.id,
    orders: [
      {
        id: order.id,
        franchiseId: franchise.id,
        storeId: store.id,
        date: expect.any(String),
        items: [{ ...orderItem, id: expect.any(Number) }],
      },
    ],
    page: 1,
  });
});

test('get orders responds 401 when auth header missing', async () => {
  const ordersRes = await request(app).get('/api/order');
  expectResponse(ordersRes, 401, { message: 'unauthorized' });
});

test('create order', async () => {
  const { user, token } = await registerDiner();
  const factoryFetch = mockFactory(true, { reportUrl: 'https://factory.test/report', jwt: 'factory.issued.jwt' });
  const orderReq = {
    franchiseId: franchise.id,
    storeId: store.id,
    items: [{ menuId: menuItem.id, description: menuItem.title, price: menuItem.price }],
  };

  const orderRes = await createOrder(token, orderReq);
  expect(orderRes.status).toBe(200);
  expect(orderRes.body).toMatchObject({
    order: { ...orderReq, id: expect.any(Number) },
    jwt: 'factory.issued.jwt',
  });

  expect(factoryFetch).toHaveBeenCalledTimes(1);
  const [, factoryReq] = factoryFetch.mock.calls[0];
  expect(factoryReq.headers.authorization).toMatch(/^Bearer /);
  expect(JSON.parse(factoryReq.body)).toEqual({
    diner: { id: user.id, name: user.name, email: user.email },
    order: orderRes.body.order,
  });

  const factoryLog = logger.sendLogToGrafana.mock.calls
    .map(([event]) => event.streams[0])
    .find((stream) => stream.stream.type === 'factory');
  expect(factoryLog.stream.level).toBe('info');
  expect(JSON.parse(factoryLog.values[0][1])).toEqual({
    userId: user.id,
    statusCode: 200,
    reqBody: { diner: { id: user.id }, order: orderRes.body.order },
    resBody: { reportUrl: 'https://factory.test/report' },
  });
});

test('create order responds 404 and saves nothing when menu item does not exist', async () => {
  const { token } = await registerDiner();
  const factoryFetch = mockFactory(true, { reportUrl: 'https://factory.test/report', jwt: 'factory.issued.jwt' });
  const orderReq = {
    franchiseId: franchise.id,
    storeId: store.id,
    items: [{ menuId: -1, description: 'Not on the menu', price: 0.05 }],
  };

  const orderRes = await createOrder(token, orderReq);
  expect(orderRes.status).toBe(404);
  expect(factoryFetch).not.toHaveBeenCalled();

  const ordersRes = await getOrders(token);
  expect(ordersRes.body.orders).toEqual([]);
});

// Pentest fix: the client used to be able to set its own price (e.g. -5 BTC).
// The server must check each item against the menu table and reject a mismatch.
test.each([
  ['a negative price', { price: -5 }],
  ['a lower price', { price: 0.0001 }],
  ['a description that is not the menu title', { description: 'Free pizza' }],
])('create order responds 400 and saves nothing when an item has %s', async (_, tamperedField) => {
  const { token } = await registerDiner();
  const factoryFetch = mockFactory(true, { reportUrl: 'https://factory.test/report', jwt: 'factory.issued.jwt' });
  const orderReq = {
    franchiseId: franchise.id,
    storeId: store.id,
    items: [{ menuId: menuItem.id, description: menuItem.title, price: menuItem.price, ...tamperedField }],
  };

  const orderRes = await createOrder(token, orderReq);
  expect(orderRes.status).toBe(400);
  expect(factoryFetch).not.toHaveBeenCalled();

  const ordersRes = await getOrders(token);
  expect(ordersRes.body.orders).toEqual([]);
});

test('unexpected errors are logged as exceptions', async () => {
  jest.spyOn(DB, 'getMenu').mockRejectedValue(new Error('connection lost'));

  const res = await request(app).get('/api/order/menu');
  expect(res.status).toBe(500);

  const exceptionLog = logger.sendLogToGrafana.mock.calls
    .map(([event]) => event.streams[0])
    .find((stream) => stream.stream.type === 'exception');
  expect(exceptionLog.stream.level).toBe('error');
  expect(JSON.parse(exceptionLog.values[0][1])).toMatchObject({
    statusCode: 500,
    message: 'connection lost',
    stack: expect.stringContaining('Error: connection lost'),
  });
});

function addMenuItem(token, item) {
  return request(app)
    .put('/api/order/menu')
    .set('Authorization', `Bearer ${token}`)
    .send(item);
}

function getOrders(token) {
  return request(app)
    .get('/api/order')
    .set('Authorization', `Bearer ${token}`);
}
