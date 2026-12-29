(() => {
  const root = document.getElementById('wcImageStudio');
  if (!root) return;
  const endpoint = '/api/tools/wanchuang/images';
  const ratios = ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4', '21:9'];
  const maxBytes = 5 * 1024 * 1024;
  const maxRefs = 4;
  const imagePattern = /^data:image\/(png|jpeg|webp);base64,/i;
  const $ = selector => root.querySelector(selector);
  const icons = () => window.lucide?.createIcons({ attrs: { 'aria-hidden': 'true' } });
  let providers = [], references = [], loading = false, generating = false, reading = false;
  let db, oldest, started = false;

  function init() {
    root.innerHTML = `
      <div class="wci-layout">
        <form class="panel composer wci-form">
          <div class="section-heading"><h2>生成设置</h2>
            <button class="quiet-button wci-refresh" type="button" title="刷新供应商和模型" aria-label="刷新供应商和模型"><i data-lucide="refresh-cw"></i>刷新模型</button>
          </div>
          <div class="wci-models">
          <div class="wci-field">
            <label for="wciProvider">供应商</label>
            <select id="wciProvider" disabled></select>
          </div>
          <div class="wci-field"><label for="wciModel">模型</label><select id="wciModel" disabled></select></div>
          </div>
          <p class="wci-config" role="status"></p>
          <div class="wci-field"><label for="wciPrompt">提示词</label>
            <textarea required id="wciPrompt" maxlength="4000" rows="5" placeholder="描述你想要的画面；带参考图时，描述要怎么改"></textarea>
          </div>
          <div class="wci-field">
            <div id="wciReferenceLabel">参考图（可选，可粘贴）</div>
            <div class="wci-refs" role="group" aria-labelledby="wciReferenceLabel">
              <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" aria-label="选择参考图">
              <button class="wci-upload" type="button" aria-label="上传参考图" title="上传参考图，最多 4 张，每张不超过 5 MB"><i data-lucide="image-plus"></i>选择图片</button>
            </div>
            <p class="wci-refhint"></p><p class="wci-error wci-referror" role="alert"></p>
          </div>
          <div class="wci-field"><div id="wciRatioLabel">比例</div>
            <div class="wci-ratios" role="group" aria-labelledby="wciRatioLabel">${ratios.map((ratio, i) => `<button type="button" aria-pressed="${i === 0}">${ratio}</button>`).join('')}</div>
          </div>
          <div class="wci-field"><label for="wciCount">张数</label><select id="wciCount">${[1,2,3,4].map(n => `<option>${n}</option>`).join('')}</select></div>
          <button class="primary-button wci-generate" type="submit" disabled><i data-lucide="sparkles"></i><span>生成图片</span></button>
          <p class="wci-error wci-result" role="status"></p>
        </form>
        <section class="panel composer wci-output" aria-label="生成记录">
          <div class="section-heading"><div><h2>生成记录</h2><p>图片仅保存在当前浏览器，请及时下载。</p></div></div>
          <p class="wci-error wci-storage" role="status"></p>
          <div class="wci-progress" role="status" hidden><i data-lucide="loader-circle"></i><span></span></div>
          <div class="empty-state wci-empty"><i data-lucide="image"></i><strong>还没有生成图片</strong><span>填写提示词并生成，图片会显示在这里。</span></div>
          <div class="wci-gallery"></div>
          <button class="quiet-button wci-more" type="button" hidden>加载更多</button>
        </section>
      </div>
      <dialog class="wci-viewer" aria-label="预览图片"><button type="button" aria-label="关闭预览"><i data-lucide="x"></i></button><img alt=""></dialog>`;
    $('#wciProvider').onchange = () => showModels();
    $('#wciModel').onchange = syncForm;
    $('#wciPrompt').oninput = syncForm;
    $('.wci-refresh').onclick = loadProviders;
    $('.wci-form').onsubmit = generate;
    $('.wci-ratios').onclick = event => {
      if (event.target.tagName !== 'BUTTON') return;
      for (const item of event.currentTarget.children) item.setAttribute('aria-pressed', String(item === event.target));
    };
    const input = $('.wci-refs input');
    $('.wci-upload').onclick = () => input.click();
    input.onchange = () => { addFiles([...input.files]); input.value = ''; };
    document.addEventListener('paste', event => {
      if (root.closest('[hidden]') || $('.wci-viewer').open) return;
      const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
      if (files.length) { event.preventDefault(); addFiles(files); }
    });
    $('.wci-more').onclick = readPage;
    const viewer = $('.wci-viewer');
    viewer.onclick = event => { if (event.target === viewer || event.target.closest('button')) viewer.close(); };
    viewer.onclose = () => $('dialog img').removeAttribute('src');
    icons();
    openHistory();
  }

  async function api(options) {
    const response = await fetch(endpoint, options);
    const result = await response.json().catch(() => null);
    if (!result || !response.ok) throw new Error(result?.error || `生图服务暂不可用（${response.status}）`);
    return result;
  }

  const provider = () => providers.find(item => item.id === $('#wciProvider').value);
  const model = () => provider()?.models.find(item => item.id === $('#wciModel').value);

  function setOptions(select, items, previousId) {
    select.replaceChildren(...items.map(item => new Option(item.name || item.id, item.id)));
    if (items.some(item => item.id === previousId)) select.value = previousId;
    if (!items.length) select.add(new Option(loading ? '正在加载…' : '暂无可用选项', ''));
    select.disabled = !items.length;
  }

  function showModels(previousId) {
    setOptions($('#wciModel'), provider()?.models || [], previousId);
    syncForm();
  }

  async function loadProviders() {
    if (loading || generating) return;
    const previousProvider = $('#wciProvider').value, previousModel = $('#wciModel').value;
    loading = true;
    providers = [];
    $('.wci-config').textContent = '';
    setOptions($('#wciProvider'), []);
    showModels();
    try {
      const data = await api();
      providers = data.providers.filter(p => p.enabled !== false).map(p => ({ ...p, models: p.models.filter(m => m.enabled !== false) })).filter(p => p.models.length);
      if (!providers.length) $('.wci-config').textContent = '暂无可用模型，请联系管理员配置生图供应商并启用模型。';
    } catch (error) {
      $('.wci-config').textContent = `${error.message} 请点击刷新重试。`;
    } finally {
      loading = false;
      setOptions($('#wciProvider'), providers, previousProvider);
      showModels(previousModel);
    }
  }

  function syncForm() {
    const edits = !!model()?.edits;
    $('.wci-refresh').disabled = loading || generating;
    $('.wci-upload').disabled = !edits || reading;
    $('.wci-upload').hidden = references.length >= maxRefs;
    $('.wci-refhint').textContent = model() && !edits ? '此模型仅支持文生图，请切换模型或移除参考图。' : 'PNG、JPG 或 WebP，最多 4 张，每张不超过 5 MB。';
    $('.wci-generate').disabled = generating || loading || reading || !model() || !$('#wciPrompt').value.trim() || (!edits && references.length > 0);
  }

  function preview(url, alt) {
    const image = $('dialog img');
    image.alt = alt;
    image.src = url;
    $('.wci-viewer').showModal();
  }

  function renderRefs() {
    root.querySelectorAll('.wci-thumb').forEach(thumb => thumb.remove());
    references.forEach((url, index) => {
      const thumb = document.createElement('div');
      thumb.className = 'wci-thumb';
      thumb.innerHTML = `<button type="button"><img alt="预览参考图 ${index+1}"></button><button type="button" aria-label="移除参考图 ${index+1}"><i data-lucide="x"></i></button>`;
      thumb.querySelector('img').src = url;
      thumb.firstChild.onclick = () => preview(url, '参考图');
      thumb.lastChild.onclick = () => {
        references.splice(index, 1);
        $('.wci-referror').textContent = '';
        renderRefs();
      };
      $('.wci-upload').before(thumb);
    });
    icons();
    syncForm();
  }

  function fileData(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('无法读取参考图，请重新选择。'));
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(files) {
    if (reading || !files.length) return;
    const error = $('.wci-referror');
    error.textContent = '';
    if (!model()?.edits) { error.textContent = '请先选择支持参考图的模型。'; return; }
    if (references.length + files.length > maxRefs) { error.textContent = '最多可添加 4 张参考图。'; return; }
    reading = true;
    syncForm();
    try {
      const urls = await Promise.all(files.map(async file => {
        if (typeof file === 'string') {
          const encoded = file.slice(file.indexOf(',') + 1);
          if (encoded.length * 3 / 4 - (encoded.match(/=*$/)[0].length) > maxBytes) throw new Error('图片超过 5 MB，请压缩后再上传。');
          return file;
        }
        if (!/^image\/(png|jpeg|webp)$/i.test(file.type) || !file.size || file.size > maxBytes) throw new Error('请选择不超过 5 MB 的 PNG、JPG 或 WebP 图片。');
        return fileData(file);
      }));
      references.push(...urls);
    } catch (e) { error.textContent = e.message; }
    finally { reading = false; renderRefs(); }
  }

  async function generate(event) {
    event.preventDefault();
    if ($('.wci-generate').disabled) return;
    const selected = model();
    const request = {
      providerId: provider().id, modelId: selected.id, prompt: $('#wciPrompt').value.trim(),
      ratio: $('.wci-ratios [aria-pressed="true"]').textContent, count: Number($('#wciCount').value), references: [...references],
    };
    generating = true;
    syncForm();
    $('.wci-result').textContent = '';
    $('.wci-generate span').textContent = '生成中…';
    $('.wci-progress span').textContent = `正在生成 ${request.count} 张图片，请勿刷新页面…`;
    $('.wci-progress').hidden = false;
    $('.wci-empty').hidden = true;
    try {
      const { images } = await api({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      if (!Array.isArray(images) || !images.length || images.some(url => typeof url !== 'string' || !imagePattern.test(url))) throw new Error('未收到可用图片，请检查模型配置。');
      for (const url of images) {
        const row = { url, prompt: request.prompt, model: selected.name || selected.id, created: Date.now() };
        if (db) {
          try { row.id = await changeHistory('add', row); }
          catch { storageWarning(); }
        }
        renderCard(row, true);
      }
      if (images.length !== request.count) $('.wci-result').textContent = `本次返回 ${images.length} 张图片，未自动补发请求。`;
      if (!root.closest('[hidden]') && $('.wci-gallery').getBoundingClientRect().top > innerHeight) $('.wci-gallery').scrollIntoView({ block: 'start' });
    } catch (error) { $('.wci-result').textContent = error.message; }
    finally {
      generating = false;
      $('.wci-progress').hidden = true;
      $('.wci-generate span').textContent = '生成图片';
      refreshEmpty();
      syncForm();
    }
  }

  function refreshEmpty() { $('.wci-empty').hidden = generating || !!$('.wci-gallery').childElementCount; }

  function renderCard(row, prepend) {
    if (!imagePattern.test(row.url)) return;
    const card = document.createElement('article');
    card.className = 'wci-card';
    card.innerHTML = `<button class="wci-picture" type="button" aria-label="预览大图"><img loading="lazy" alt=""></button>
      <div class="wci-caption"><p></p><small></small>
        <div class="wci-actions">
          <a class="quiet-button"><i data-lucide="download"></i>下载</a><button class="quiet-button" type="button">复用提示词</button><button class="quiet-button" type="button">作为参考图</button>
          <button class="quiet-button" type="button" title="删除记录" aria-label="删除记录"><i data-lucide="trash-2"></i></button>
        </div>
      </div>`;
    const [picture, reuse, reference, remove] = card.querySelectorAll('button');
    const image = card.querySelector('img'), link = card.querySelector('a');
    const updateMeta = () => {
      card.querySelector('small').textContent = [row.model, image.naturalWidth && `${image.naturalWidth}×${image.naturalHeight}`, new Date(row.created).toLocaleString('zh-CN', {hour12:false})].filter(Boolean).join(' · ');
    };
    image.onload = updateMeta;
    image.src = link.href = row.url;
    image.alt = row.prompt;
    updateMeta();
    link.download = `万创-${row.created}.${row.url.match(imagePattern)[1]}`;
    card.querySelector('p').textContent = row.prompt;
    card.querySelector('p').title = row.prompt;
    picture.onclick = () => preview(row.url, row.prompt);
    reuse.onclick = () => {
      $('#wciPrompt').value = row.prompt;
      $('#wciPrompt').focus();
      syncForm();
    };
    reference.onclick = async () => {
      await addFiles([row.url]);
      $('.wci-refs').scrollIntoView({block:'nearest'});
    };
    remove.onclick = async () => {
      if (!confirm('从当前浏览器删除这张图片及生成记录？')) return;
      if (row.id !== undefined) {
        try { await changeHistory('delete', row.id); }
        catch { $('.wci-storage').textContent = '无法删除本地记录，请检查浏览器存储权限。'; return; }
      }
      card.remove();
      if (!$('.wci-gallery').childElementCount && !$('.wci-more').hidden) readPage();
      refreshEmpty();
    };
    if (prepend) $('.wci-gallery').prepend(card);
    else $('.wci-gallery').append(card);
    refreshEmpty();
    icons();
  }

  function storageWarning() {
    $('.wci-storage').textContent = '浏览器存储不可用或空间不足，部分图片仅在本页可见，请及时下载。';
  }

  function openHistory() {
    try {
      const open = indexedDB.open('wanchuang-images', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('images', { keyPath: 'id', autoIncrement: true });
      open.onerror = open.onblocked = storageWarning;
      open.onsuccess = () => {
        db = open.result;
        db.onversionchange = () => { db.close(); db = null; storageWarning(); };
        readPage();
      };
    } catch { storageWarning(); }
  }

  function changeHistory(operation, value) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('images', 'readwrite');
      const request = transaction.objectStore('images')[operation](value);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  // Read only the visible page: each record may contain a multi-megabyte data URL.
  function readPage() {
    const more = $('.wci-more');
    more.hidden = true;
    let count = 0;
    try {
      const range = oldest ? IDBKeyRange.upperBound(oldest, true) : null;
      const request = db.transaction('images').objectStore('images').openCursor(range, 'prev');
      request.onerror = storageWarning;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (count++ === 8) { more.hidden = false; return; }
        oldest = cursor.key;
        renderCard(cursor.value, false);
        cursor.continue();
      };
    } catch { storageWarning(); }
  }

  window.openWcImageStudio = () => {
    if (!started) { init(); started = true; }
    loadProviders();
  };
})();
