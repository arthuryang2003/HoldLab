'use strict';
const { ShanghaiTable } = require('./table');
exports.createTable = (changed, service) => new ShanghaiTable(changed, service.delay);
