// قفل بكلمة سر: تُطلب مرة واحدة على كل جهاز، ولا تُحفظ الكلمة نفسها بل رمزها المشفّر
const HASH = '808e337d0a9b3228cbca09efecc01f7786a608a83814d64ce0c3e721b34dd5b4';
const KEY = 'unlock';

async function sha256(t) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function gate(title, color) {
  try { if (localStorage.getItem(KEY) === HASH) return; } catch {}
  const wrap = document.createElement('div');
  wrap.style.cssText = `position:fixed;inset:0;z-index:100;background:${color};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;color:#fff;font-family:inherit;direction:rtl`;
  wrap.innerHTML = `
    <img src="icons/icon-192.png" style="width:84px;height:84px;border-radius:20px;box-shadow:0 4px 16px rgba(0,0,0,.4)">
    <div style="font-size:22px;font-weight:700">${title}</div>
    <div style="font-size:14px;opacity:.8">أدخلي كلمة السر</div>
    <input type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
      style="width:min(280px,80vw);padding:14px;border-radius:12px;border:0;font-size:18px;text-align:center;direction:ltr">
    <button style="width:min(280px,80vw);padding:14px;border-radius:12px;border:0;font-size:17px;font-weight:700;background:#fff;color:#222">دخول</button>
    <div class="err" style="font-size:14px;color:#ffd0d0;min-height:20px"></div>`;
  document.body.append(wrap);
  const inp = wrap.querySelector('input'), err = wrap.querySelector('.err');
  const tryIt = async () => {
    if (await sha256(inp.value.trim()) === HASH) {
      try { localStorage.setItem(KEY, HASH); } catch {}
      wrap.remove();
    } else { err.textContent = 'كلمة السر غير صحيحة'; inp.select(); }
  };
  wrap.querySelector('button').onclick = tryIt;
  inp.onkeydown = e => { if (e.key === 'Enter') tryIt(); };
  setTimeout(() => inp.focus(), 300);
}
