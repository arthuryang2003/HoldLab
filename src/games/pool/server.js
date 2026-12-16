'use strict';
const {PoolTable}=require('./table');
exports.createTable=(changed,service)=>new PoolTable(changed,service.practice||service.clubPractice);
