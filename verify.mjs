import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync as read,rmSync,copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {verifyRelease} from './web/payments/release.js';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const folder='build/outputs/apk/debug/';
const meta=JSON.parse(read(folder+'output-metadata.json'));
assert.equal(meta.applicationId,'br.com.zypay.app.teste');
assert.equal(meta.elements.length,1);
assert.ok(meta.elements[0].versionCode>=Number(read('version.txt')));
const apk=folder+meta.elements[0].outputFile;
const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT;
if(!sdk) throw Error('Defina ANDROID_HOME.');
const signer=join(sdk,'build-tools',process.env.ZY_BUILD_TOOLS||'35.0.1','lib','apksigner.jar');
const java=process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin','java'):'java';
execFileSync(java,['-jar',signer,'verify','--verbose','--print-certs',apk],{stdio:'inherit',windowsHide:true});
const tmp=mkdtempSync(join(tmpdir(),'zy-check-apk-'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
try {
  execFileSync('tar',['-xf',apk,'-C',tmp,'assets/'],{windowsHide:true});
  const asset=name=>read(join(tmp,'assets',name));
  const {release,assets}=JSON.parse(asset('zy-version.json'));
  for (const [name,expected] of Object.entries(assets)) {
    assert.match(name,/^[\w./-]+$/);
    assert.ok(!name.includes('..') && (!name.endsWith('.php') || name==='index.php'));
    assert.equal(hash(asset(name)),expected,name);
  }
  for (const file of ['android.js','mobile.html','p2p/release.json','app.js']) assert.ok(assets[file]);
  assert.deepEqual(asset('p2p/release.json'),read('web/p2p/release.json'));
  assert.equal(await verifyRelease(asset('p2p/release.json'),asset),release);
  assert.ok(!asset('index.php').includes('<?'));
  copyFileSync(apk,'Zypay.apk');
  console.log('OK Android',release,'versão',meta.elements[0].versionName,'SHA256',hash(read('Zypay.apk')));
} finally {
  if(dirname(resolve(tmp))===resolve(tmpdir()))rmSync(tmp,{recursive:true,force:true,maxRetries:5});
}
