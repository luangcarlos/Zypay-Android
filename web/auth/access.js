import {
  AccountError, checks, isCurrent, login, nameHint, normalize, passwordRules, register,
  readPrivateKey, updateAccount, validName, checkRecovery,startReset,configureSms,forgetSession
} from './accounts.js';
import { gateway } from './sms.js';

const $ = id => document.getElementById(id);
const IDLE = 10 * 60 * 1000;
const MAX_AGE = 8 * 60 * 60 * 1000;
const expired = 'Sessão encerrada. Entre novamente.';

function confirmMatch(password, confirmation) {
  if (normalize(password) !== normalize(confirmation)) throw new AccountError('As senhas não coincidem.');
}

async function run(form, error, operation) {
  if (form.hasAttribute('aria-busy')) return;
  error.textContent = '';
  form.setAttribute('aria-busy', 'true');
  const submit = form.querySelector('button.primary');
  const text = submit.textContent;
  submit.textContent = 'Aguarde…';
  submit.disabled = true;
  for (const input of form.querySelectorAll('input')) input.readOnly = true;
  try { await operation(); }
  catch (e) {
    if (form.isConnected) error.textContent = e instanceof AccountError
      ? e.message : 'Não foi possível concluir a operação. Tente novamente.';
  } finally {
    form.removeAttribute('aria-busy');
    submit.disabled = false;
    submit.textContent = text;
    for (const input of form.querySelectorAll('input')) input.readOnly = false;
  }
}

// keep(): chamado quando a sessão expira sozinha (10 min parado ou 8 h). Se devolver true, a tela
// volta ao login, mas a carteira continua destravada em memória para o motor seguir com as
// ofertas publicadas e as negociações em andamento em segundo plano (pedido do Luan, 18/12).
export function createAccess(ico, onEnter, onExit, onUpdate, keep = () => false) {
  let current = null, started = 0, last = 0, timer, lockedAccount;
  const channel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('zy2-auth:' + new URL('../', import.meta.url).pathname.toLowerCase()) : null;

  function field(id, label, placeholder, type = 'text') {
    const secret = type === 'password';
    const optional = id === 'backupPassword' || id === 'backupImportPassword';
    const previous = ['pass', 'accountCurrent', 'renamePassword', 'walletPassword','payPassword','backupLogin','smsPassword'].includes(id);
    const attrs = optional ? 'autocomplete="off"'
      : id === 'user' ? 'autocapitalize="none" spellcheck="false" autocomplete="username"'
      : secret ? 'autocomplete="' + (previous ? 'current-password' : 'new-password') + '"' : '';
    return `<label for="${id}">${label}</label><div class="${secret ? 'field' : ''}">
      <input id="${id}" type="${type}" placeholder="${placeholder}" ${attrs} ${optional ? '' : 'required'}>
      ${secret ? `<button class="eye" type="button" data-eye="${id}" aria-label="Mostrar senha">${ico('eye')}</button>` : ''}
    </div>`;
  }

  function eye(id, button) {
    const input = button.closest('.field')?.querySelector('input');
    if (!input || input.id!==id || input.disabled) return;
    const start=input.selectionStart, end=input.selectionEnd;
    input.type = input.type === 'password' ? 'text' : 'password';
    if (start!==null) input.setSelectionRange(start,end);
    button.setAttribute('aria-pressed',String(input.type==='text'));
    button.innerHTML = ico(input.type === 'password' ? 'eye' : 'eyeoff');
    button.setAttribute('aria-label', input.type === 'password' ? 'Mostrar senha' : 'Ocultar senha');
  }

  const rules = () => '<div class="rules" id="rules">' +
    passwordRules.map(text => '<div>○ ' + text + '</div>').join('') + '</div>';

  function showRules() {
    const input = $('newpass') || $('accountNew');
    if (!input || !$('rules')) return;
    const passed = checks(input.value, current?.username || $('user')?.value);
    $('rules').innerHTML = passed.map((ok, i) =>
      `<div class="${ok ? 'ok' : ''}">${ok ? '✓' : '○'} ${passwordRules[i]}</div>`).join('');
    const meter = $('strength') || document.createElement('div');
    meter.className = meter.id = 'strength';
    if (!meter.isConnected) $('rules').before(meter);
    const ready = passed.every(Boolean);
    const progress = ready ? 5 : Math.min(4, Math.ceil([...input.value.slice(0, 32)].length / 4));
    meter.innerHTML = `<div class="strength-track">${[0,1,2,3,4].map(i =>
      '<i class="' + (i < progress ? 'on' : '') + '"></i>').join('')}</div>
      ${ready ? '<small>Requisitos atendidos</small>' : ''}`;
  }

  const tokenField='<label for="smsCode">Código recebido por SMS</label><input id="smsCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required>';
  function enter(form,account) {
    if (!form.isConnected || current) return;
    // Outra conta entrando no lugar da que ficou em segundo plano: a carteira antiga sai da memória.
    if (lockedAccount && lockedAccount!==account.id) forgetSession(lockedAccount);
    lockedAccount=null;
    current=account;
    started=last=Date.now();
    schedule();
    try {onEnter();}
    catch {end('Não foi possível abrir a conta. Entre novamente.');}
  }
  function smsScreen(title,body,button,submit) {
    const form=document.createElement('form');
    form.id='form';
    form.noValidate=true;
    form.innerHTML=`<button type="button" class="link" data-show="login">← Voltar ao login</button>
      <h2>${title}</h2>${body}<div id="error" class="error" role="alert"></div><button class="primary">${button}</button>`;
    $('screen').replaceChildren(form);
    form.onsubmit=e=>{
      e.preventDefault();
      run(form,$('error'),()=>submit(form));
    };
  }
  function resetScreen() {
    smsScreen('Recuperação de senha',field('user','Nome de usuário','Seu usuário'),'Enviar código',async form=>{
      const name=$('user').value.trim().toLowerCase();
      if (!validName(name)) throw new AccountError('Informe seu usuário.');
      const {reset,suffix}=await startReset(name);
      if (!form.isConnected) return;
      smsScreen('Redefinir senha',`<p>Informe o código enviado para o seu celular com final -${suffix}.</p>`+
        tokenField+field('newpass','Nova senha','8 a 128 caracteres','password')+rules()+
        field('confirm','Confirmar nova senha','Repita a senha','password'),'Redefinir senha',async screen=>{
          const password=$('newpass').value;
          confirmMatch(password,$('confirm').value);
          const changed=await reset($('smsCode').value.trim(),password);
          channel?.postMessage(changed);
          if (screen.isConnected) {
            if (lockedAccount===changed.account) {lockedAccount=null;onExit(false);}
            show('login','Senha redefinida. Entre com a nova senha.');
          }
        });
      $('newpass').oninput=showRules;
    });
    const input=$('user'),form=input.form,button=form.querySelector('.primary'),message=$('error');
    let lookup,revision=0;
    button.hidden=true;
    input.oninput=()=>{
      clearTimeout(lookup);
      const name=input.value.trim().toLowerCase(),stamp=++revision;
      button.hidden=true;
      message.textContent='';
      if (!name) return;
      lookup=setTimeout(async()=>{
        if (!form.isConnected || form.hasAttribute('aria-busy')) return;
        try {
          if (!validName(name)) throw new AccountError(nameHint);
          await checkRecovery(name);
          if (stamp===revision && form.isConnected) button.hidden=false;
        } catch (err) {
          if (stamp===revision && form.isConnected && !form.hasAttribute('aria-busy'))
            message.textContent=err instanceof AccountError?err.message:'Não foi possível consultar a recuperação.';
        }
      },350);
    };
    if (input.value) input.oninput();
  }
  async function smsPanel(done) {
    const account=current,root=$('smsOptions');
    if (!account || !root) return;
    const available=await gateway(account.id).catch(()=>null);
    if (!available || !root.isConnected || account!==current) return;
    root.hidden=false;
    root.innerHTML=`<h3>Segurança por SMS</h3><p>${account.phone?'Recuperação ativa · final '+account.phone.slice(-4):
      'Confirme seu celular para recuperar a senha pelo TextBee. A recuperação cria uma cópia cifrada da chave que este navegador consegue abrir após o código.'}</p>
      <form id="smsForm" novalidate>
      ${account.phone?'':field('smsPhone','Celular com DDD','+55 11 99999-9999','tel')}
      <label><input type="checkbox" id="smsTwo" ${account.twoFactor?'checked':''}>Exigir segundo fator por SMS ao entrar</label>
      ${field('smsPassword','Senha da conta','Digite sua senha','password')}
      ${account.protected?field('smsSecond','Senha de transações','Digite sua senha de transações','password'):''}
      <div class="error" role="alert"></div>
      <button class="primary">Enviar código</button>
      ${account.phone?'<button class="secondary" value="remove">Desativar segurança por SMS</button>':''}</form>`;
    const form=$('smsForm');
    const valid=()=>form.isConnected && active() && account===current;
    form.onsubmit=e=>{
      e.preventDefault();
      const remove=e.submitter?.value==='remove';
      run(form,form.querySelector('.error'),async()=>{
        const complete=await configureSms(account,$('smsPassword').value,$('smsSecond')?.value,$('smsPhone')?.value,
          $('smsTwo').checked,remove);
        if (!valid()) return;
        form.innerHTML=tokenField+'<div class="error" role="alert"></div><button class="primary">Confirmar código</button>';
        form.onsubmit=event=>{
          event.preventDefault();
          run(form,form.querySelector('.error'),async()=>{
            const updated=await complete($('smsCode').value.trim(),valid);
            channel?.postMessage({account:updated.id,revision:updated.revision});
            if (!valid()) return;
            current=updated;
            onUpdate?.();
            done();
          });
        };
      });
    };
  }
  function show(page, notice = '') {
    if (current) return;
    const screen = $('screen');
    const link = (text, target) => `<button type="button" class="link" data-show="${target}">${text}</button>`;
    if (page==='recover') return resetScreen();
    if (page === 'created') {
      screen.innerHTML = `<div class="success">${ico('check')}</div>
        <h2>Conta criada!</h2>
        <button class="primary" data-show="login">Voltar ao login</button>`;
      return;
    }

    const creating = page === 'register';
    const form = document.createElement('form');
    form.id = 'form';
    form.noValidate = true;
    form.innerHTML = (creating ?
      link('← Voltar', 'login') + '<h2>Crie sua conta</h2>' +
      field('user', 'Nome de usuário', 'Ex.: maria') + '<div class="hint" id="uh">' + nameHint + '</div>' +
      field('newpass', 'Senha', 'Crie uma senha', 'password') + rules() +
      field('confirm', 'Confirmar senha', 'Repita a senha', 'password') :
      '<div class="tag">BEM-VINDO</div>' +
      field('user', 'Nome de usuário', 'Seu usuário') + field('pass', 'Senha', 'Sua senha', 'password') +
      '<div class="right">' + link('Esqueci minha senha', 'recover') + '</div>') +
      '<div class="error" id="error" role="alert"></div><button class="primary" type="submit">' +
      (creating ? 'Criar conta' : 'Entrar') + '</button>';
    screen.replaceChildren(form);
    screen.insertAdjacentHTML('beforeend', '<div class="bottom">' +
      (creating ? 'Já tem conta? ' + link('Entrar','login') : 'Ainda não tem conta? ' + link('Criar conta','register')) + '</div>');
    $('error').textContent = notice;
    if (!creating) screen.insertAdjacentHTML('beforeend','<div class="bottom"><button type="button" class="link" data-action="importAtLogin">Importar backup</button></div>');
    if (creating) {
      $('user').oninput = () => {
        const valid = validName($('user').value);
        $('uh').textContent = valid ? '✓ Nome de usuário válido' : nameHint;
        $('uh').className = valid ? 'hint ok' : 'hint';
        showRules();
      };
      $('newpass').oninput = showRules;
      showRules();
    }
    form.onsubmit = e => {
      e.preventDefault();
      run(form, $('error'), async () => {
        const username = $('user').value;
        if (creating) {
          const password = $('newpass').value;
          confirmMatch(password, $('confirm').value);
          await register(username, password);
          if (form.isConnected) show('created');
          return;
        }
        const password = $('pass').value;
        $('pass').value = '';
        if (!username.trim() || !password) throw new AccountError('Informe seu usuário e sua senha.');
        const account = await login(username.trim().toLowerCase(), password);
        if (!form.isConnected || current) return;
        if (account.finish) return smsScreen('Confirme o segundo fator',tokenField,'Entrar',async challenge=>{
          enter(challenge,await account.finish($('smsCode').value.trim()));
        });
        enter(form,account);
      });
    };
  }

  function change(kind, success) {
    if (!active()) return;
    const transaction=kind==='transaction';
    const removal=kind==='removeTransaction';
    const rename = kind === 'username';
    const wallet = kind === 'wallet';
    const error = $(removal?'removeTransactionError':transaction?'transactionError':wallet ? 'walletError' : rename ? 'accountUserError' : 'accountPasswordError');
    const form = error.closest('form');
    const initial = current;
    run(form, error, async () => {
      const input = $(removal?'removeTransactionLogin':transaction?'transactionLogin':wallet ? 'walletPassword' : rename ? 'renamePassword' : 'accountCurrent');
      const password = input.value;
      input.value = '';
      if (rename) $('accountUserSuccess').textContent = '';
      if (!password) throw new AccountError('Informe sua senha atual.');
      const valid = () => form.isConnected && active() && current === initial;
      if (wallet && initial.address !== null) {
        const second=$('exportPassword')?.value;
        if ($('exportPassword')) $('exportPassword').value='';
        if ($('exportCheck')?.value.trim()!==initial.address.slice(-6))
          throw new AccountError('Confira os seis últimos caracteres do endereço da sua carteira.');
        const secret = await readPrivateKey(initial, password,second);
        if (valid() && !document.hidden) success(secret);
        return;
      }
      const changes = removal ? {removeTransaction:true,old:$('removeTransactionOld').value} : transaction ? {transaction:$('transactionNew').value,old:$('transactionOld')?.value} : wallet ? { createWallet: true }
        : rename ? { username: $('accountUser').value } : { password: $('accountNew').value };
      if (kind === 'password') confirmMatch(changes.password, $('accountConfirm').value);
      if (removal) $('removeTransactionOld').value='';
      if (transaction) {
        confirmMatch(changes.transaction,$('transactionConfirm').value);
        if ($('transactionOld')) $('transactionOld').value='';
      }
      const updated = await updateAccount(initial, password, changes, valid);
      channel?.postMessage({ account: updated.id, revision: updated.revision });
      if (current !== initial || !active()) return;
      current = updated;
      onUpdate?.();
      if (form.isConnected) success();
    });
  }

  function end(message = '', automaticLock = false) {
    let background = false;
    if (automaticLock) { try { background = !!keep(); } catch {} }
    if (!background) forgetSession(current?.id);
    lockedAccount = automaticLock ? current.id : null;
    current = null;
    clearTimeout(timer);
    onExit(automaticLock, background);
    show('login', message);
  }

  function active() {
    if (!current) return false;
    const now = Date.now();
    if (now < last || now - last >= IDLE || now - started >= MAX_AGE) {
      end(expired, true);
      return false;
    }
    return true;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (active()) schedule();
    }, Math.max(1, Math.min(last + IDLE, started + MAX_AGE) - Date.now()));
  }

  if (channel) channel.onmessage = ({ data }) => {
    if (current && data?.account === current.id && data.revision !== current.revision) end(expired);
    else if (lockedAccount && data?.account === lockedAccount) end();
  };
  async function revalidate() {
    if (!active()) return;
    const account = current;
    const valid = await isCurrent(account).catch(() => false);
    if (current === account && !valid) end(expired);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) revalidate();
  });
  window.addEventListener('pagehide', () => {
    if (current || lockedAccount) end();
    else show('login');
  });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'input', 'click', 'submit']) {
    document.addEventListener(type, event => {
      if (!current) return;
      if (!active()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (event.isTrusted) {
        last = Date.now();
      }
    }, true);
  }

  document.addEventListener('mousedown',e=>{
    if(e.target.closest('button[data-eye]')) e.preventDefault();
  });
  document.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.dataset.show && !current) show(button.dataset.show);
    if (button.dataset.eye && (active() || button.closest('#screen'))) eye(button.dataset.eye, button);
  });

  return Object.freeze({
    field, rules, showRules, change, active,smsPanel,
    get account() { return active() ? current : null; },
    start: () => show('login'),
    logout() {
      if (current) channel?.postMessage({ account: current.id });
      end();
    }
  });
}
