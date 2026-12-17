'use strict';
const {FogbellTable}=require('./table');
exports.FogbellTable=FogbellTable;
exports.createTable=(changed,service={})=>new FogbellTable(changed,{practice:service.practice||service.clubPractice});
