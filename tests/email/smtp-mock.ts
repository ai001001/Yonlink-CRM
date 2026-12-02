/**
 * 测试用的本地 SMTP 服务（只在测试中使用，不加密，只监听 127.0.0.1）：按顺序响应 SMTP 命令，记录收到的邮件；
 * 可设置收件人或正文结束时的响应（如 451 暂时失败、550 永久失败）与延迟。
 * A local SMTP server for tests (tests only, plain text, 127.0.0.1): answers SMTP commands, records received mail, and
 * can be told how to answer RCPT or end-of-data (e.g. 451 temporary or 550 permanent failure) and to delay.
 */
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/** 收到的邮件 / a received message */
export interface ReceivedMail {
  from: string;
  to: string[];
  data: string;
}

/** 模拟服务 / the mock server */
export interface SmtpMock {
  port: number;
  received: ReceivedMail[];
  /** 正文结束时的响应（默认 250）/ the answer at end of data (default 250) */
  dataReply: () => string;
  /** 回应前的延迟（毫秒）/ delay before answering (ms) */
  delayMs: number;
  close: () => Promise<void>;
}

/**
 * 启动模拟 SMTP 服务（端口 0 为随机端口）。
 * Start the mock SMTP server (port 0 picks a free port).
 */
export async function startSmtpMock(port = 0): Promise<SmtpMock> {
  const sockets = new Set<Socket>();
  const mock: SmtpMock = { port: 0, received: [], dataReply: () => '250 2.0.0 OK queued', delayMs: 0, close: async () => {} };
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = '';
    let inData = false;
    let current: ReceivedMail = { from: '', to: [], data: '' };
    const reply = (line: string) => setTimeout(() => socket.writable && socket.write(`${line}\r\n`), mock.delayMs);
    socket.write('220 mock.smtp ESMTP ready\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          current.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          const answer = mock.dataReply();
          if (answer.startsWith('250')) mock.received.push(current);
          current = { from: '', to: [], data: '' };
          reply(answer);
          continue;
        }
        const i = buffer.indexOf('\r\n');
        if (i < 0) return;
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') reply('250-mock.smtp\r\n250 8BITMIME');
        else if (cmd === 'HELO') reply('250 mock.smtp');
        else if (cmd === 'MAIL') {
          current.from = line.slice(10).replace(/[<>]/g, '').split(' ')[0] ?? '';
          reply('250 2.1.0 OK');
        } else if (cmd === 'RCPT') {
          current.to.push(line.slice(8).replace(/[<>]/g, '').split(' ')[0] ?? '');
          reply('250 2.1.5 OK');
        } else if (cmd === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (cmd === 'RSET' || cmd === 'NOOP') reply('250 OK');
        else if (cmd === 'QUIT') {
          socket.end('221 Bye\r\n');
          return;
        } else reply('502 Command not implemented');
      }
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  mock.port = (server.address() as AddressInfo).port;
  mock.close = async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  };
  return mock;
}
