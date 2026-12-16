'use strict';
const {MahjongTable}=require('./table');
exports.createTable=(changed,service)=>new MahjongTable(changed,service.delay);
