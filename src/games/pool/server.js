'use strict';
const {PoolTable}=require('./table');
exports.createTable=(changed,service={})=>new PoolTable(changed,Boolean(service.practice||service.clubPractice));
