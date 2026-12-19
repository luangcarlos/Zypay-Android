import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync as read,rmSync,copyFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {verifyRelease} from './web/payments/release.js';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
// node verify.mjs           → APK de testes (debug), copiado para Zypay.apk
// node verify.mjs --release → APK de produção, que não pode usar a chave de depuração
const releaseBuild=process.argv.includes('--release');
const folder=releaseBuild?'build/outputs/apk/release/':'build/outputs/apk/debug/';
const meta=JSON.parse(read(folder+'output-metadata.json'));
assert.equal(meta.applicationId,releaseBuild?'br.com.zypay.app':'br.com.zypay.app.teste');
assert.equal(meta.elements.length,1);
assert.ok(meta.elements[0].versionCode>=Number(read('version.txt')));
const apk=folder+meta.elements[0].outputFile;
const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT;
if(!sdk) throw Error('Defina ANDROID_HOME.');
const signer=join(sdk,'build-tools',process.env.ZY_BUILD_TOOLS||'35.0.1','lib','apksigner.jar');
const java=process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin','java'):'java';
const signature=execFileSync(java,['-jar',signer,'verify','--verbose','--print-certs',apk],{encoding:'utf8',windowsHide:true});
console.log(signature);
assert.match(signature,/Verified using v2 scheme \(APK Signature Scheme v2\): true/);
// --test-key: APK de testes para publicação, que precisa da chave fixa e não de uma chave de depuração descartável.
if(releaseBuild || process.argv.includes('--test-key'))
  assert.ok(!/CN=Android Debug/.test(signature),'APK publicado assinado com a chave de depuração');
// O manifesto compilado precisa manter as proteções declaradas.
const aapt=join(sdk,'build-tools',process.env.ZY_BUILD_TOOLS||'35.0.1',process.platform==='win32'?'aapt2.exe':'aapt2');
const tree=execFileSync(aapt,['dump','xmltree','--file','AndroidManifest.xml',apk],{encoding:'utf8',windowsHide:true,maxBuffer:1<<24});
const attr=name=>[...tree.matchAll(new RegExp(':'+name+'\\(0x[0-9a-f]+\\)=([^\\s]+)','g'))].map(m=>m[1]);
assert.deepEqual(attr('allowBackup'),['false']);
assert.deepEqual(attr('usesCleartextTraffic'),['false']);
assert.ok(attr('debuggable').every(v=>v==='false'),'APK depurável');
assert.equal(attr('networkSecurityConfig').length,1);
assert.equal(attr('taskAffinity').length,1,'taskAffinity vazio ausente');
for (const p of ['INTERNET','ACCESS_NETWORK_STATE','CAMERA','NFC','HIDE_OVERLAY_WINDOWS','USE_BIOMETRIC','FOREGROUND_SERVICE',
  'FOREGROUND_SERVICE_SPECIAL_USE','POST_NOTIFICATIONS','WAKE_LOCK'])
  assert.ok(tree.includes('"android.permission.'+p+'"'),p);
// O serviço em primeiro plano não pode ser chamado por outros aplicativos.
assert.match(tree,/KeepAliveService"[^]*?exported\(0x[0-9a-f]+\)=false/,'KeepAliveService exportado');
// Os receptores da atualização automática também não podem ser chamados por outros aplicativos.
for (const r of ['InstallReceiver','UpdatedReceiver'])
  assert.match(tree,new RegExp(r+'"[^]*?exported\\(0x[0-9a-f]+\\)=false'),r+' exportado');
const permissions=[...tree.matchAll(/"android\.permission\.([A-Z_]+)"/g)].map(m=>m[1]);
assert.ok(permissions.every(p=>['INTERNET','ACCESS_NETWORK_STATE','CAMERA','NFC','HIDE_OVERLAY_WINDOWS','USE_BIOMETRIC','FOREGROUND_SERVICE',
  'FOREGROUND_SERVICE_SPECIAL_USE','POST_NOTIFICATIONS','WAKE_LOCK','REQUEST_INSTALL_PACKAGES'].includes(p)),
  'Permissão inesperada: '+permissions);
const tmp=mkdtempSync(join(tmpdir(),'zy-check-apk-'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
try {
  // O tar do Windows (bsdtar) lê ZIP; no Linux e no macOS do CI usa-se unzip.
  if(process.platform==='win32') execFileSync('tar',['-xf',apk,'-C',tmp,'assets/'],{windowsHide:true});
  else execFileSync('unzip',['-q',apk,'assets/*','-d',tmp]);
  const asset=name=>read(join(tmp,'assets',name));
  const {release,assets}=JSON.parse(asset('zy-version.json'));
  for (const [name,expected] of Object.entries(assets)) {
    assert.match(name,/^[\w./-]+$/);
    assert.ok(!name.includes('..') && (!name.endsWith('.php') || name==='index.php' || name==='fraudes.php'));
    assert.equal(hash(asset(name)),expected,name);
  }
  for (const file of ['android.js','mobile.html','p2p/release.json','app.js']) assert.ok(assets[file]);
  assert.deepEqual(asset('p2p/release.json'),read('web/p2p/release.json'));
  assert.equal(await verifyRelease(asset('p2p/release.json'),asset),release);
  assert.ok(!asset('index.php').includes('<?'));
  if (assets['fraudes.php']) assert.ok(!asset('fraudes.php').includes('<?'));
  copyFileSync(apk,releaseBuild?'Zypay-release.apk':'Zypay.apk');
  console.log('OK Android',release,'versão',meta.elements[0].versionName,'SHA256',hash(read(releaseBuild?'Zypay-release.apk':'Zypay.apk')));
} finally {
  if(dirname(resolve(tmp))===resolve(tmpdir()))rmSync(tmp,{recursive:true,force:true,maxRetries:5});
}
