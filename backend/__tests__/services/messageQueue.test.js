/**
 * R3 coverage: messageQueue RabbitMQ + in-memory fallback. amqplib is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.RABBITMQ_URL = 'amqp://127.0.0.1:1';

const connectMock = jest.fn();

jest.unstable_mockModule('amqplib', () => ({
  default: { connect: connectMock },
}));

const { messageQueue } = await import('../../services/messageQueue.js');

function makeChannel() {
  const consumers = {};
  return {
    assertQueue: jest.fn(async () => ({})),
    sendToQueue: jest.fn(async () => true),
    consume: jest.fn(async (queue, handler) => {
      consumers[queue] = handler;
      return { consumerTag: queue };
    }),
    ack: jest.fn(),
    close: jest.fn(async () => {}),
    _consumers: consumers,
  };
}

function makeConnection(channel) {
  const handlers = {};
  return {
    createChannel: jest.fn(async () => channel),
    on: jest.fn((event, handler) => {
      handlers[event] = handler;
    }),
    close: jest.fn(async () => {}),
    _handlers: handlers,
  };
}

describe('messageQueue', () => {
  beforeEach(() => {
    connectMock.mockReset();
    messageQueue.isConnected = false;
    messageQueue.channel = null;
    messageQueue.connection = null;
    messageQueue.fallbackQueue = {
      ai_agent_tasks: [],
      trading_signals: [],
      notifications: [],
    };
  });

  afterEach(async () => {
    await messageQueue.close();
  });

  it('falls back to in-memory queues when RabbitMQ connect fails', async () => {
    connectMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await messageQueue.connect();
    expect(messageQueue.getStatus().fallbackMode).toBe(true);

    expect(await messageQueue.publishAgentTask({ id: 1 })).toBe(false);
    expect(await messageQueue.publishTradingSignal({ id: 2 })).toBe(false);
    expect(await messageQueue.publishNotification({ id: 3 })).toBe(false);
    expect(messageQueue.getStatus().queueSizes.ai_agent_tasks).toBe(1);

    const seen = [];
    expect(await messageQueue.consumeAgentTasks((task) => seen.push(task))).toBe(false);
    expect(await messageQueue.consumeTradingSignals((s) => seen.push(s))).toBe(false);
    expect(await messageQueue.consumeNotifications((n) => seen.push(n))).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(seen.length).toBe(3);
  });

  it('publishes and consumes through a mocked RabbitMQ channel', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    connectMock.mockResolvedValueOnce(connection);
    await messageQueue.connect();
    expect(messageQueue.getStatus().connected).toBe(true);

    expect(await messageQueue.publishAgentTask({ agent: 'risk' })).toBe(true);
    expect(await messageQueue.publishTradingSignal({ side: 'buy' })).toBe(true);
    expect(await messageQueue.publishNotification({ msg: 'hi' })).toBe(true);

    const tasks = [];
    expect(await messageQueue.consumeAgentTasks((t) => tasks.push(t))).toBe(true);
    expect(await messageQueue.consumeTradingSignals((t) => tasks.push(t))).toBe(true);
    expect(await messageQueue.consumeNotifications((t) => tasks.push(t))).toBe(true);

    channel._consumers.ai_agent_tasks({ content: Buffer.from(JSON.stringify({ agent: 'risk' })) });
    channel._consumers.trading_signals({ content: Buffer.from(JSON.stringify({ side: 'buy' })) });
    channel._consumers.notifications({ content: Buffer.from(JSON.stringify({ msg: 'hi' })) });
    channel._consumers.ai_agent_tasks(null);
    expect(tasks).toHaveLength(3);
    expect(channel.ack).toHaveBeenCalledTimes(3);

    connection._handlers.error(new Error('conn error'));
    expect(messageQueue.isConnected).toBe(false);
    messageQueue.isConnected = true;
    connection._handlers.close();
    expect(messageQueue.isConnected).toBe(false);
  });

  it('falls back when publish/consume throw on a connected channel', async () => {
    const channel = makeChannel();
    channel.sendToQueue.mockRejectedValue(new Error('send failed'));
    channel.consume.mockRejectedValue(new Error('consume failed'));
    connectMock.mockResolvedValueOnce(makeConnection(channel));
    await messageQueue.connect();

    expect(await messageQueue.publishAgentTask({ id: 't' })).toBe(false);
    expect(await messageQueue.publishTradingSignal({ id: 's' })).toBe(false);
    expect(await messageQueue.publishNotification({ id: 'n' })).toBe(false);
    expect(await messageQueue.consumeAgentTasks(() => {})).toBe(false);
    expect(await messageQueue.consumeTradingSignals(() => {})).toBe(false);
    expect(await messageQueue.consumeNotifications(() => {})).toBe(false);
  });
});
