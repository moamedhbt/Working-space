'use strict';
const assert=require('assert');const fs=require('fs');
const source=fs.readFileSync(require('path').join(__dirname,'../client/src/components/DirectionAssistant.jsx'),'utf8');
const start=source.indexOf('function normalizeIntent('),end=source.indexOf('export default function DirectionAssistant',start);
assert(start>=0&&end>start);const detect=Function(source.slice(start,end)+'\nreturn asksToCreateOperator;')();
for(const text of ['Je veux creer un operateur','Tu peux créer un opérateur ?', 'Ajoute un nouvel opérateur','Créer opérateur','recruter un operateur'])assert.equal(detect(text),true,text);
for(const text of ['Je veux supprimer les opérateurs','supprime cet opérateur','je veux désactiver un opérateur','je ne veux pas créer un opérateur','je veux pas créer un opérateur','Crée un OF pour un opérateur','ajoute un opérateur au planning'])assert.equal(detect(text),false,text);
console.log('✅ Intention opérateur : création, suppression, négation et affectation distinctes');
