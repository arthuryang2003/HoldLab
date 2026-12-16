'use strict';
const {PokerFloorTable}=require('./floorTable');
exports.createTable=(changed,service)=>new PokerFloorTable(changed,service.room);
