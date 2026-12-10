'use strict';

const { parentPort } = require('worker_threads');
const { solvePostflopGto } = require('./gtoPostflopSolver');

if (parentPort) {
  parentPort.on('message', (message) => {
    const id = message && message.id !== undefined ? message.id : null;
    try {
      const input = message && message.input !== undefined ? message.input : message;
      const result = solvePostflopGto(input);
      parentPort.postMessage({ id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        error: err && err.message ? err.message : String(err)
      });
    }
  });
}

module.exports = { solvePostflopGto };
