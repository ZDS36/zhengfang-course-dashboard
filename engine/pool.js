'use strict';

const { fork } = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');

const GROUP_SIZE = 16;
function createPool(size = GROUP_SIZE, launch = fork) {
  const groups = new Set();
  let next = 0;
  function openGroup() {
    const worker = launch(path.join(__dirname, 'group.js'), [], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const jobs = new Map();
    const forceStopped = new Set();
    const group = { jobs, worker, draining: false, forceStopped };
    groups.add(group);
    function finish(token, code, signal) {
      const job = jobs.get(token);
      if (!job) return;
      jobs.delete(token);
      forceStopped.delete(token);
      if (!jobs.size) {
        groups.delete(group);
        if (worker.connected) worker.disconnect();
      } else if (group.draining && jobs.size === forceStopped.size && typeof worker.kill === 'function') {
        groups.delete(group);
        try { worker.kill(); } catch {}
      }
      job.emit('exit', code, signal);
    }
    group.finish = finish;
    worker.on('message', message => {
      const job = jobs.get(message.token);
      if (!job) return;
      if (message.type === 'log') job.stdout.emit('data', message.line);
      else if (message.type === 'exit') finish(message.token, message.code);
      else if (message.type === 'runner') job.emit('message', message);
    });
    function lost(code, signal) {
      groups.delete(group);
      for (const token of jobs.keys()) finish(token, code || 1, signal);
    }
    worker.once('exit', lost);
    worker.on('error', () => { if (!worker.pid) lost(1); });
    return group;
  }

  function start(dir) {
    const group = [...groups].find(g => !g.draining && g.worker.connected && g.jobs.size < size) || openGroup();
    const { jobs, worker, finish, forceStopped } = group;
    const token = ++next;
    let pendingStop;
    let stopGeneration = 0;
    const job = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), workerPid: worker.pid,
      stop(options) {
        if (!jobs.has(token)) return Promise.resolve();
        const retry = options && options.retry;
        if (pendingStop && !retry) return pendingStop.promise;
        // 先监听退出，再发送。断联或发送失败只能结束本次等待，不能释放任务槽。
        if (!pendingStop) {
          const wait = {};
          wait.promise = new Promise((resolve, reject) => {
            wait.exited = resolve;
            wait.reject = reject;
          });
          job.once('exit', wait.exited);
          pendingStop = wait;
        }
        const wait = pendingStop;
        const generation = ++stopGeneration;
        function onSend(error) {
          if (!error || !jobs.has(token) || generation !== stopGeneration || pendingStop !== wait) return;
          job.removeListener('exit', wait.exited);
          pendingStop = null;
          wait.reject(error);
        }
        const force = Boolean(retry && options.force);
        try {
          if (force && jobs.size === 1 && typeof worker.kill === 'function') {
            // kill 发出后 IPC 可能仍处于连接状态，禁止给即将退出的进程分配新账号。
            group.draining = true;
            groups.delete(group);
            if (worker.kill() === false) onSend(new Error('停止未确认，工作进程未退出'));
          } else if (!worker.connected) {
            onSend(new Error('停止未确认，工作进程通信已断开'));
          } else {
            if (force) {
              group.draining = true;
              forceStopped.add(token);
              if (jobs.size === forceStopped.size && typeof worker.kill === 'function') {
                groups.delete(group);
                if (worker.kill() === false) onSend(new Error('停止未确认，工作进程未退出'));
                return wait.promise;
              }
            }
            worker.send(force ? { type: 'stop', token, force: true } : { type: 'stop', token }, onSend);
          }
        } catch (error) {
          onSend(error);
        }
        return wait.promise;
      }
    });
    jobs.set(token, job);
    try {
      worker.send({ type: 'start', token, dir });
    } catch (err) {
      finish(token, 1);
      throw err;
    }
    return job;
  }
  return { start };
}

module.exports = { createPool, GROUP_SIZE };
