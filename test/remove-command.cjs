'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const vscode=require('vscode');
exports.run=async()=>{
 const {KAA_ROOT:root,KAA_RESULT:out,KAA_REGISTRY:dir}=process.env;
 const id='YuanhaoLiu.kiro-auto-approve';
 assert.equal(path.dirname(out),root);
 assert.equal(path.dirname(dir),root);
 assert.equal(path.dirname(vscode.extensions.getExtension(id).extensionPath),dir);
 await vscode.commands.executeCommand('workbench.extensions.uninstallExtension',id);
 await new Promise(resolve=>setTimeout(resolve,1200));
 fs.writeFileSync(out,JSON.stringify({phase:'uninstall',ok:true}),{flag:'wx'});
};
