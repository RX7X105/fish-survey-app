const $=id=>document.getElementById(id);
const KEY="fishSurveyApp_v1";
const PHOTO_DB="fishSurveyPhotoDB_v1";
let photoDbPromise=null;
let persistQueue=Promise.resolve();
const persistedPhotoData=new Map();
let db={locations:[],fishMaster:[],surveys:[],currentId:null};
let pendingCsv=[];
let selectedFish=null;
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
function localDateValue(d=new Date()){const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,"0"),day=String(d.getDate()).padStart(2,"0");return `${y}-${m}-${day}`}
function localTimeValue(d=new Date()){return `${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`}
function openPhotoDb(){
  if(!("indexedDB" in window))return Promise.reject(new Error("このブラウザはIndexedDBに対応していません。"));
  if(!photoDbPromise)photoDbPromise=new Promise((resolve,reject)=>{
    const req=indexedDB.open(PHOTO_DB,1);
    req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains("photos"))d.createObjectStore("photos",{keyPath:"id"});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error("写真データベースを開けませんでした。"));
  });
  return photoDbPromise;
}
function photoTransaction(mode,action){return openPhotoDb().then(d=>new Promise((resolve,reject)=>{
  const tx=d.transaction("photos",mode),store=tx.objectStore("photos");let result;
  try{result=action(store)}catch(e){reject(e);return;}
  tx.oncomplete=()=>resolve(result?.result);tx.onerror=()=>reject(tx.error||new Error("写真データの保存に失敗しました。"));tx.onabort=()=>reject(tx.error||new Error("写真データの処理が中断されました。"));
}));}
function dataUrlToBlob(data){return fetch(data).then(r=>r.blob())}
function blobToDataUrl(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);})}
function eachPhoto(callback){for(const survey of db.surveys||[]){for(const point of survey.environmentPoints||[])for(const photo of point.photos||[])callback(photo);for(const fish of survey.fish||[])for(const photo of fish.photos||[])callback(photo);}}
async function load(){
  try{const x=JSON.parse(localStorage.getItem(KEY));if(x)db={...db,...x};}catch(e){console.warn("保存データの読み込みに失敗しました",e);}
  let migrated=0,restored=0,failed=0;
  try{
    const d=await openPhotoDb();
    const getPhoto=id=>new Promise((resolve,reject)=>{const tx=d.transaction("photos","readonly"),req=tx.objectStore("photos").get(id);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error)});
    const puts=[];
    eachPhoto(photo=>{
      if(!photo.id)photo.id=uid();
      if(photo.data){puts.push(dataUrlToBlob(photo.data).then(blob=>photoTransaction("readwrite",store=>store.put({id:photo.id,blob,mime:blob.type||"image/jpeg"}))).then(()=>{persistedPhotoData.set(photo.id,photo.data);migrated++;}).catch(()=>failed++));}
      else puts.push(getPhoto(photo.id).then(async record=>{if(record?.blob){photo.data=await blobToDataUrl(record.blob);persistedPhotoData.set(photo.id,photo.data);restored++;}else failed++;}).catch(()=>failed++));
    });
    await Promise.all(puts);
    await persist(migrated?`写真を新しい保存方式へ移行しました（${migrated}枚）`:"データを読み込みました");
  }catch(e){
    console.error("IndexedDBを利用できません",e);
    // IndexedDB非対応時は従来方式のデータを維持し、写真のない状態で上書きしない。
    $("saveStatus").textContent="写真保存領域を開けません。データのバックアップを確認してください。";
  }
  if(failed)console.warn(`読み込めなかった写真：${failed}枚`);
}
async function removeOrphanPhotoBlobs(){
  const d=await openPhotoDb();
  const keys=await new Promise((resolve,reject)=>{const tx=d.transaction("photos","readonly"),req=tx.objectStore("photos").getAllKeys();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error)});
  const live=new Set();eachPhoto(photo=>{if(photo.id)live.add(photo.id)});
  const stale=keys.filter(id=>!live.has(id));
  if(stale.length)await photoTransaction("readwrite",store=>stale.forEach(id=>store.delete(id)));
  stale.forEach(id=>persistedPhotoData.delete(id));
}
function persist(msg="自動保存済み"){
  persistQueue=persistQueue.then(async()=>{
    let idbReady=false;
    try{
      await openPhotoDb();
      const writes=[];
      eachPhoto(photo=>{
        if(!photo.id)photo.id=uid();
        if(photo.data&&persistedPhotoData.get(photo.id)!==photo.data)writes.push(dataUrlToBlob(photo.data).then(blob=>photoTransaction("readwrite",store=>store.put({id:photo.id,blob,mime:blob.type||"image/jpeg"}))).then(()=>persistedPhotoData.set(photo.id,photo.data)));
      });
      await Promise.all(writes);
      await removeOrphanPhotoBlobs();
      idbReady=true;
    }catch(e){console.error("写真のIndexedDB保存に失敗しました",e);}
    const snapshot=JSON.parse(JSON.stringify(db));
    if(idbReady){
      for(const survey of snapshot.surveys||[]){
        for(const point of survey.environmentPoints||[])for(const photo of point.photos||[])delete photo.data;
        for(const fish of survey.fish||[])for(const photo of fish.photos||[])delete photo.data;
      }
    }
    try{localStorage.setItem(KEY,JSON.stringify(snapshot));$("saveStatus").textContent=msg+" ・ "+new Date().toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit"});}
    catch(e){$("saveStatus").textContent="保存に失敗しました。すぐにバックアップを出力してください。";console.error(e);}
  });
  return persistQueue;
}
function current(){return db.surveys.find(s=>s.id===db.currentId)}
function ensureEnvironmentPoints(s){if(s&&!Array.isArray(s.environmentPoints))s.environmentPoints=[];return s?.environmentPoints||[]}
function newSurvey(){const s={id:uid(),location:"",date:localDateValue(),startTime:"",endTime:"",weather:"",airTemp:"",waterTemp:"",notes:"",fish:[],environmentPoints:[],updated:new Date().toISOString(),status:"入力中"};db.surveys.unshift(s);db.currentId=s.id;selectedFish=null;renderAll();persist("新しい調査を作成しました")}
function ensureSurvey(){if(!current())newSurvey();return current()}
function saveFields(){const s=ensureSurvey();s.date=$("surveyDate").value;s.startTime=$("startTime").value;s.endTime=$("endTime").value;s.weather=$("weather").value;s.airTemp=$("airTemp").value;s.waterTemp=$("waterTemp").value;s.notes=$("notes").value;s.updated=new Date().toISOString();persist()}
// 地点名の変更は、現在の調査レコードの名称だけを書き換える。
// 魚種・体長・尾数などの記録は保持し、別調査への切り替えは行わない。
function switchLocation(){
  const s=ensureSurvey();
  const nextLocation=$("locationInput").value.trim();
  s.location=nextLocation;
  s.date=$("surveyDate").value;
  s.startTime=$("startTime").value;
  s.endTime=$("endTime").value;
  s.weather=$("weather").value;
  s.airTemp=$("airTemp").value;
  s.waterTemp=$("waterTemp").value;
  s.notes=$("notes").value;
  s.updated=new Date().toISOString();
  if(nextLocation&&!db.locations.includes(nextLocation))db.locations.push(nextLocation);
  renderLocationOptions();
  persist("地点名を変更して保存しました（魚種・計測データは保持）");
  renderEnvironmentPoints();
  renderFishPhotos();
  renderSaved();
}
function renderFields(){const s=ensureSurvey();$("locationInput").value=s.location||"";$("surveyDate").value=s.date||localDateValue();$("startTime").value=s.startTime||"";$("endTime").value=s.endTime||"";$("weather").value=s.weather||"";$("airTemp").value=s.airTemp||"";$("waterTemp").value=s.waterTemp||"";$("notes").value=s.notes||"";renderLocationOptions();renderEnvironmentPoints()}
function renderLocationOptions(){$("locationOptions").innerHTML=db.locations.map(x=>`<option value="${esc(x)}"></option>`).join("")}
function renderFishCandidates(){
  const raw=$("fishSearch").value.trim();
  const q=raw.toLocaleLowerCase();
  const box=$("fishCandidates");
  // 検索文字が入力されるまでは候補一覧を表示しない
  if(!q){box.innerHTML="";box.classList.add("hidden");return;}
  const names=db.fishMaster.filter(n=>n.toLocaleLowerCase().includes(q)).slice(0,80);
  const exactExists=db.fishMaster.some(n=>n.trim().toLocaleLowerCase()===q);
  const candidates=names.map(n=>`<button class="fishitem" data-candidate="${attr(n)}"><span class="name">${esc(n)}</span><span class="meta">選択</span></button>`).join("");
  const addButton=exactExists?"":`<button class="fishitem" data-add-search-fish="1"><span class="name">「${esc(raw)}」を魚類マスターに追加</span><span class="meta">追加して記録</span></button>`;
  box.innerHTML=(candidates||'<div class="muted">一致する魚種がありません。</div>')+addButton;
  box.classList.remove("hidden");
  document.querySelectorAll("[data-candidate]").forEach(b=>b.onclick=()=>chooseFish(b.dataset.candidate));
  const add=document.querySelector("[data-add-search-fish]");
  if(add)add.onclick=()=>addSearchFishToMaster();
}
function addSearchFishToMaster(){
  const name=$("fishSearch").value.trim();
  if(!name)return;
  const existing=db.fishMaster.find(n=>n.trim().toLocaleLowerCase()===name.toLocaleLowerCase());
  const savedName=existing||name;
  if(!existing)db.fishMaster.push(name);
  persist("魚種をマスターに追加しました");
  renderMasters();
  chooseFish(savedName);
}
function chooseFish(name){const s=ensureSurvey();let f=s.fish.find(x=>x.name===name);if(!f){f={id:uid(),name,unit:"cm",lengths:Array(10).fill(""),extra:0};s.fish.push(f)}selectedFish=f.id;$("fishSearch").value="";renderFishCandidates();renderFish();focusFirstEmptyLength();renderSummary();persist("魚種を選択・保存しました")}
function trimEmptyLengthSlots(f){
  if(!Array.isArray(f.lengths))f.lengths=[];
  // 未入力欄をすべて取り除き、入力済み体長を前に詰める
  f.lengths=f.lengths.filter(v=>v!==""&&v!==null&&v!==undefined);
}
function trimSurveyLengthSlots(s){(s?.fish||[]).forEach(trimEmptyLengthSlots)}
function renderFish(){const s=ensureSurvey();$("fishList").innerHTML=s.fish.map(f=>{const n=f.lengths.filter(v=>v!==""&&v!==null).length;const total=n+(Number(f.extra)||0);return `<button class="fishitem ${selectedFish===f.id?"active":""}" data-fish="${f.id}"><span class="name">${esc(f.name)}</span><span class="meta">${total}個体</span></button>`}).join("")||'<div class="muted">魚種を検索して追加してください。</div>';document.querySelectorAll("[data-fish]").forEach(b=>b.onclick=()=>{selectedFish=b.dataset.fish;renderFish();focusFirstEmptyLength();});renderEditor()}
function focusFirstEmptyLength(){
  const f=current()?.fish.find(x=>x.id===selectedFish);if(!f)return;
  const inputs=[...document.querySelectorAll("[data-length]")];
  const target=inputs.find(inp=>!String(f.lengths[Number(inp.dataset.length)]??"").trim());
  if(target)target.focus();
}
function saveLengthInput(inp,f){
  const index=Number(inp.dataset.length),val=inp.value.trim();
  if(val!==""&&!/^\d+(\.\d)?$/.test(val)){
    alert("体長は数値・小数点以下1桁まで入力してください。");
    inp.value=f.lengths[index]||"";
    return false;
  }
  f.lengths[index]=val;updateFishStats();renderSummary();persist();return true;
}
function renderEditor(){
  const s=ensureSurvey(),f=s.fish.find(x=>x.id===selectedFish);
  $("fishEditor").classList.toggle("hidden",!f);$("fishEditorEmpty").classList.toggle("hidden",!!f);
  if(!f)return;
  $("selectedFishName").textContent=f.name;$("unit").value=f.unit||"cm";$("extraCount").value=f.extra??0;
  $("lengthGrid").innerHTML=f.lengths.map((v,i)=>`<div class="lengthcell"><span>${i+1}</span><input data-length="${i}" type="text" inputmode="decimal" pattern="[0-9]*[.]?[0-9]?" autocomplete="off" enterkeyhint="${i===f.lengths.length-1?"done":"next"}" placeholder="体長" value="${attr(v??"")}"></div>`).join("");
  document.querySelectorAll("[data-length]").forEach(inp=>{
    inp.onchange=()=>saveLengthInput(inp,f);
    inp.onkeydown=event=>{
      if(event.key!=="Enter")return;
      const inputs=[...document.querySelectorAll("[data-length]")],pos=inputs.indexOf(inp);
      if(!saveLengthInput(inp,f)){event.preventDefault();return;}
      const next=inputs.slice(pos+1).find(field=>!String(f.lengths[Number(field.dataset.length)]??"").trim());
      if(next){event.preventDefault();next.focus();}
    };
  });
  updateFishStats();renderFishPhotos();
}
function fishPhotoFilename(f,index){const s=current();return `${safeFilePart(s?.location||"地点未設定")}_${safeFilePart(f?.name||"生物")}_${String(index+1).padStart(2,"0")}.jpg`}
function renderFishPhotos(){
  const s=current(),f=s?.fish.find(x=>x.id===selectedFish),box=$("fishPhotos");if(!box)return;if(!f){box.innerHTML="";return;}
  if(!Array.isArray(f.photos))f.photos=[];const points=ensureEnvironmentPoints(s);
  box.innerHTML=`<div class="fish-photo-grid">${f.photos.map((photo,i)=>{const envExists=points.some(p=>p.id===photo.environmentPointId);const opts='<option value="" '+(!photo.environmentPointId?'selected':'')+'>環境を指定しない</option>'+points.map(p=>`<option value="${attr(p.id)}" ${p.id===photo.environmentPointId?'selected':''}>${esc(p.name||"環境名未設定")}</option>`).join("")+(photo.environmentPointId&&!envExists?`<option value="${attr(photo.environmentPointId)}" selected>（削除済みの環境）</option>`:"");return `<div class="fish-photo-card"><img src="${photo.data}" alt="${esc(f.name)}の生物写真 ${i+1}" loading="lazy"><div class="tiny" style="margin:5px 0">写真 ${i+1}</div><label>採取環境</label><select data-fish-photo-env="${i}">${opts}</select><div class="tiny" data-fish-photo-env-status="${i}" style="margin:4px 0">${photo.environmentPointId&&envExists?'保存済み：'+esc(points.find(p=>p.id===photo.environmentPointId)?.name||''):'環境未指定'}</div><label>写真メモ</label><input data-fish-photo-memo="${i}" value="${attr(photo.memo||"")}" placeholder="例：側面、色彩、同定用など"><div class="actions" style="margin-top:7px"><button type="button" class="secondary small" data-fish-photo-download="${i}">写真を保存</button><button type="button" class="danger small" data-fish-photo-delete="${i}">削除</button></div><div class="tiny">${esc(fishPhotoFilename(f,i))}</div></div>`}).join("")}</div><label class="photo-add-label">生物写真を撮影・追加</label><input class="photo-input" type="file" accept="image/*" capture="environment" id="fishPhotoInput"><div class="tiny">写真ごとに採取環境を指定できます。選択すると自動保存され、再表示後も選択状態が残ります。体長計測のデータには影響しません。</div>`;
  box.querySelectorAll("[data-fish-photo-env]").forEach(el=>el.onchange=()=>{const i=Number(el.dataset.fishPhotoEnv),photo=f.photos[i];if(!photo)return;photo.environmentPointId=el.value||null;persist("生物写真の採取環境を保存しました");const status=box.querySelector(`[data-fish-photo-env-status="${i}"]`);if(status){const point=points.find(p=>p.id===photo.environmentPointId);status.textContent=point?`保存済み：${point.name||"環境名未設定"}`:"環境未指定";}});
  box.querySelectorAll("[data-fish-photo-memo]").forEach(el=>el.onchange=()=>{f.photos[Number(el.dataset.fishPhotoMemo)].memo=el.value.trim();persist("生物写真のメモを保存しました")});
  box.querySelectorAll("[data-fish-photo-download]").forEach(btn=>btn.onclick=()=>{const i=Number(btn.dataset.fishPhotoDownload),photo=f.photos[i];if(!photo)return;const a=document.createElement("a");a.href=photo.data;a.download=fishPhotoFilename(f,i);document.body.appendChild(a);a.click();a.remove()});
  box.querySelectorAll("[data-fish-photo-delete]").forEach(btn=>btn.onclick=()=>{const i=Number(btn.dataset.fishPhotoDelete);if(!f.photos[i])return;if(!confirm("この生物写真を削除しますか？"))return;f.photos.splice(i,1);persist("生物写真を削除しました");renderFishPhotos()});
  const input=$("fishPhotoInput");input.onchange=async()=>{const file=input.files?.[0];if(!file)return;try{const data=await compressPhoto(file);f.photos.push({id:uid(),data,environmentPointId:null,memo:"",addedAt:new Date().toISOString()});persist("生物写真を保存しました");renderFishPhotos();alert("生物写真をアプリ内に保存しました。写真ごとに採取環境を指定できます。")}catch(e){alert("写真を読み込めませんでした。別の写真でもう一度お試しください。")}};
}
function updateFishStats(){const f=current()?.fish.find(x=>x.id===selectedFish);if(!f)return;const n=f.lengths.filter(v=>v!==""&&v!==null&&v!==undefined).length;const extra=Number($("extraCount").value)||0;$("measuredCount").textContent=n;$("totalCount").textContent=n+extra;const meta=document.querySelector(`[data-fish="${f.id}"] .meta`);if(meta)meta.textContent=(n+extra)+"個体"}
function renderSummary(){const s=current();if(!s||!s.fish.length){$("summary").textContent="まだ魚種が登録されていません。";return}$("summary").innerHTML=s.fish.map(f=>{const n=f.lengths.filter(v=>v!==""&&v!==null).length,ex=Number(f.extra)||0;return `<div class="row" style="padding:7px 0;border-bottom:1px solid #e4ebe7"><div><b>${esc(f.name)}</b><div class="tiny">体長記録 ${n}個・追加 ${ex}個</div></div><b class="fit">${n+ex}個体</b></div>`}).join("")}
function surveyBaseLabel(s){return `${s.location||"地点未設定"}　${s.date||"日付未設定"}`}
function surveyGroup(s){return db.surveys.filter(x=>surveyBaseLabel(x)===surveyBaseLabel(s))}
function surveyNumber(s){const same=surveyGroup(s);return same.length>1?same.length-same.findIndex(x=>x.id===s.id):null}
function surveyDisplayLabel(s){const base=surveyBaseLabel(s),number=surveyNumber(s);return number?`${base}（${number}）`:base}
function renderSaved(){
  const sorted=[...db.surveys].sort((a,b)=>String(b.date||"").localeCompare(String(a.date||""))||String(a.location||"").localeCompare(String(b.location||""),"ja")||db.surveys.indexOf(a)-db.surveys.indexOf(b));
  $("savedList").innerHTML=sorted.map(s=>{const number=surveyNumber(s);return `<div class="saved-item"><button class="fishitem saved-load" data-load="${attr(s.id)}"><span class="name">${esc(surveyBaseLabel(s))}</span>${number?`<span class="survey-number">${number}</span>`:""}<span class="meta">${(s.fish||[]).length}魚種 ・ ${ensureEnvironmentPoints(s).length}ポイント ・ ${esc(s.status||"入力中")}</span></button><button class="danger small saved-delete" data-delete="${attr(s.id)}" aria-label="${esc(surveyDisplayLabel(s))}を削除">削除</button></div>`}).join("")||'<div class="muted">保存済み調査はありません。</div>';
  document.querySelectorAll("[data-load]").forEach(b=>b.onclick=()=>{db.currentId=b.dataset.load;selectedFish=null;showTab("survey");renderAll();persist("保存済み調査を読み込みました")});
  document.querySelectorAll("[data-delete]").forEach(b=>b.onclick=()=>deleteSurvey(b.dataset.delete));
}
function deleteSurvey(id){
  const target=db.surveys.find(s=>s.id===id);
  if(!target)return;
  const location=target.location||"地点未設定";
  const date=target.date||"日付未設定";
  const fishCount=(target.fish||[]).length;
  if(!confirm(`次の調査票を削除します。

地点名：${location}
調査日：${date}
魚種数：${fishCount}

この調査票に記録された魚種・体長・個体数がすべて削除されます。
この操作は取り消せません。

地点マスター・魚類マスターは削除されません。
削除してよろしいですか？`))return;
  db.surveys=db.surveys.filter(s=>s.id!==id);
  if(db.currentId===id){
    selectedFish=null;
    if(db.surveys.length){db.currentId=db.surveys[0].id;renderAll();persist("調査票を削除しました。別の保存済み調査を表示しています。");}
    else{db.currentId=null;newSurvey();persist("調査票を削除しました。新しい調査票を用意しました。");}
  }else{
    persist("調査票を削除しました");
    renderSaved();
  }
}
function safeFilePart(value){
  return String(value||"").trim().replace(/[\\/:*?"<>|]/g,"_").replace(/[. ]+$/g,"").slice(0,70)||"未設定";
}
function environmentPhotoFilename(point,index){
  const s=current();
  const base=`${safeFilePart(s?.location||"地点未設定")}_${safeFilePart(point?.name||"環境")}`;
  return `${base}_${String(index+1).padStart(2,"0")}.jpg`;
}
function renderEnvironmentPoints(){
  const s=current();
  const points=ensureEnvironmentPoints(s);
  const box=$("environmentPoints");
  if(!box)return;
  box.innerHTML=points.map((p,i)=>{
    const hasGps=Number.isFinite(Number(p.latitude))&&Number.isFinite(Number(p.longitude))&&p.latitude!==null&&p.longitude!==null&&p.latitude!==""&&p.longitude!=="";
    const detail=hasGps?`緯度：${Number(p.latitude).toFixed(6)} ／ 経度：${Number(p.longitude).toFixed(6)}<br>測位精度：約${Math.round(Number(p.accuracy)||0)} m<br>取得：${esc(p.capturedAt?new Date(p.capturedAt).toLocaleString("ja-JP"):"")}`:'GPS座標：未取得';
    const photos=Array.isArray(p.photos)?p.photos:[];
    const photoHtml=photos.map((photo,j)=>`<div class="env-photo"><img src="${photo.data}" alt="${esc(p.name)}の写真 ${j+1}" loading="lazy"><div class="actions"><button type="button" class="secondary small" data-download-photo="${attr(p.id)}" data-photo-index="${j}">写真を保存</button><button type="button" class="danger small" data-delete-photo="${attr(p.id)}" data-photo-index="${j}">写真を削除</button></div><div class="tiny">${esc(environmentPhotoFilename(p,j))}</div></div>`).join("");
    return `<div class="env-point"><div class="row" style="align-items:end"><div style="flex:1;min-width:0"><label>環境名（変更できます）</label><input type="text" data-env-name="${attr(p.id)}" value="${attr(p.name||"")}" placeholder="環境名"></div><button class="danger small fit" data-delete-env="${attr(p.id)}">削除</button></div><div class="coords">${detail}</div><div class="env-photos">${photoHtml}</div><label class="photo-add-label">環境写真を撮影・追加</label><input class="photo-input" type="file" accept="image/*" capture="environment" data-add-photo="${attr(p.id)}"><div class="tiny">複数枚追加できます。写真はアプリ内に保存され、保存時のファイル名は「地点名_環境名_番号.jpg」です。</div></div>`;
  }).join("")||'<div class="muted">環境記録はまだ登録されていません。</div>';
  document.querySelectorAll("[data-env-name]").forEach(inp=>inp.onchange=()=>{
    const point=points.find(p=>p.id===inp.dataset.envName);if(!point)return;
    const nextName=inp.value.trim();
    if(!nextName){alert("環境名を空欄にはできません。");inp.value=point.name||"";return;}
    if(nextName===point.name)return;
    point.name=nextName;
    persist("環境名を変更して保存しました");
    renderEnvironmentPoints();
    renderFishPhotos();
    renderSaved();
  });
  document.querySelectorAll("[data-delete-env]").forEach(b=>b.onclick=()=>{
    const target=points.find(p=>p.id===b.dataset.deleteEnv);if(!target)return;
    if(!confirm(`「${target.name||"環境名未設定"}」の環境記録と登録写真を削除しますか？`))return;
    s.environmentPoints=points.filter(p=>p.id!==b.dataset.deleteEnv);persist("環境記録を削除しました");renderEnvironmentPoints();renderSaved();
  });
  document.querySelectorAll("[data-add-photo]").forEach(inp=>inp.onchange=async()=>{
    const file=inp.files?.[0];if(!file)return;
    const target=points.find(p=>p.id===inp.dataset.addPhoto);if(!target)return;
    try{
      const data=await compressPhoto(file);
      if(!Array.isArray(target.photos))target.photos=[];
      target.photos.push({data,addedAt:new Date().toISOString()});
      persist("環境写真を保存しました");renderEnvironmentPoints();renderSaved();
      alert("環境写真をアプリ内に保存しました。必要に応じて「写真を保存」から端末にも保存できます。");
    }catch(err){alert("写真を読み込めませんでした。別の写真でもう一度お試しください。");}
  });
  document.querySelectorAll("[data-download-photo]").forEach(b=>b.onclick=()=>{
    const point=points.find(p=>p.id===b.dataset.downloadPhoto);const j=Number(b.dataset.photoIndex);const photo=point?.photos?.[j];if(!photo)return;
    const a=document.createElement("a");a.href=photo.data;a.download=environmentPhotoFilename(point,j);document.body.appendChild(a);a.click();a.remove();
  });
  document.querySelectorAll("[data-delete-photo]").forEach(b=>b.onclick=()=>{
    const point=points.find(p=>p.id===b.dataset.deletePhoto);const j=Number(b.dataset.photoIndex);if(!point?.photos?.[j])return;
    if(!confirm("この環境写真をアプリ内の記録から削除しますか？"))return;
    point.photos.splice(j,1);persist("環境写真を削除しました");renderEnvironmentPoints();
  });
}
function compressPhoto(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onerror=reject;reader.onload=()=>{
      const img=new Image();img.onerror=reject;img.onload=()=>{
        const max=1440,scale=Math.min(1,max/Math.max(img.width,img.height));
        const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
        const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL("image/jpeg",0.78));
      };img.src=reader.result;
    };reader.readAsDataURL(file);
  });
}
function saveEnvironmentNameOnly(){
  const name=$("environmentName").value.trim();
  if(!name){alert("環境名を入力してください。");$("environmentName").focus();return;}
  const s=ensureSurvey();
  ensureEnvironmentPoints(s).push({id:uid(),name,latitude:null,longitude:null,accuracy:null,capturedAt:null});
  $("environmentName").value="";$("environmentPointForm").classList.add("hidden");
  $("gpsStatus").textContent="環境名だけで保存しました（GPS座標なし）。";
  persist("環境名を保存しました");renderEnvironmentPoints();renderSaved();
}
function captureEnvironmentPoint(){
  const name=$("environmentName").value.trim();
  if(!name){alert("環境名を入力してください。");$("environmentName").focus();return;}
  if(!navigator.geolocation){$("gpsStatus").textContent="この端末・ブラウザでは位置情報を利用できません。「環境名だけで保存」を利用できます。";return;}
  const button=$("captureEnvironmentPoint");button.disabled=true;button.textContent="GPS取得中…";
  $("gpsStatus").textContent="端末のGPS位置を取得しています。取得できない場合も環境名だけで保存できます。";
  navigator.geolocation.getCurrentPosition(position=>{
    const s=ensureSurvey();const coords=position.coords;
    ensureEnvironmentPoints(s).push({id:uid(),name,latitude:coords.latitude,longitude:coords.longitude,accuracy:coords.accuracy,capturedAt:new Date(position.timestamp||Date.now()).toISOString()});
    $("environmentName").value="";$("environmentPointForm").classList.add("hidden");button.disabled=false;button.textContent="GPSを取得して登録";
    $("gpsStatus").textContent="GPS環境記録を登録しました。";persist("GPS環境記録を登録しました");renderEnvironmentPoints();renderSaved();
  },error=>{
    let message="位置情報を取得できませんでした。";
    if(error.code===1)message="位置情報の利用が許可されていません。ブラウザ・端末の設定で位置情報を許可してください。";
    else if(error.code===2)message="現在地を特定できません。屋外など受信しやすい場所で再試行してください。";
    else if(error.code===3)message="GPS取得がタイムアウトしました。少し待ってから再試行してください。";
    $("gpsStatus").textContent=message+" 「環境名だけで保存」ならGPSなしで登録できます。";button.disabled=false;button.textContent="GPSを取得して登録";
  },{enableHighAccuracy:true,timeout:25000,maximumAge:0});
}
async function exportEnvironmentPoints(){
  const rows=[["調査票名","調査地点","調査日","開始時刻","終了時刻","環境名","記録番号","緯度","経度","測位精度(m)","取得日時","写真枚数"]];
  db.surveys.forEach(s=>ensureEnvironmentPoints(s).forEach((p,i)=>rows.push([surveyDisplayLabel(s),s.location,s.date,s.startTime,s.endTime,p.name,i+1,p.latitude,p.longitude,p.accuracy,p.capturedAt,(p.photos||[]).length])));
  if(rows.length===1){alert("保存済みの環境記録がありません。");return;}
  await download("環境記録_全調査データ.csv",rows.map(r=>r.map(csvCell).join(",")).join("\r\n"));
}
function renderMasters(){renderLocationOptions();$("locationMasterList").innerHTML=db.locations.map((n,i)=>`<div class="row"><input data-loc="${i}" value="${attr(n)}"><button class="danger small fit" data-delloc="${i}">削除</button></div>`).join("")||'<div class="muted">地点マスターはまだありません。</div>';document.querySelectorAll("[data-loc]").forEach(inp=>inp.onchange=()=>{const i=+inp.dataset.loc,v=inp.value.trim();if(v){db.locations[i]=v;db.locations=[...new Set(db.locations)];persist();renderMasters()}});document.querySelectorAll("[data-delloc]").forEach(b=>b.onclick=()=>{if(confirm("地点マスターから削除しますか？保存済み調査の地点名は変更されません。")){db.locations.splice(+b.dataset.delloc,1);persist();renderMasters()}});$("fishMasterList").innerHTML=db.fishMaster.map((n,i)=>`<div class="row"><input data-mf="${i}" value="${attr(n)}"><button class="danger small fit" data-delf="${i}">削除</button></div>`).join("")||'<div class="muted">魚種マスターはまだありません。CSVを取り込むか追加してください。</div>';document.querySelectorAll("[data-mf]").forEach(inp=>inp.onchange=()=>{let i=+inp.dataset.mf,v=inp.value.trim();if(v){db.fishMaster[i]=v;db.fishMaster=[...new Set(db.fishMaster)];persist();renderMasters();renderFishCandidates()}});document.querySelectorAll("[data-delf]").forEach(b=>b.onclick=()=>{const name=db.fishMaster[+b.dataset.delf];if(confirm(name+"をマスターから削除しますか？既存調査の記録は残ります。")){db.fishMaster.splice(+b.dataset.delf,1);persist();renderMasters();renderFishCandidates()}})}
function showTab(tab){document.querySelectorAll("main>section").forEach(x=>x.classList.add("hidden"));$("tab-"+tab).classList.remove("hidden");document.querySelectorAll("[data-tab]").forEach(b=>{b.classList.toggle("active",b.dataset.tab===tab);b.classList.toggle("secondary",b.dataset.tab!==tab)});if(tab==="saved")renderSaved();if(tab==="masters")renderMasters()}
function renderAll(){renderFields();renderFishCandidates();renderFish();renderSummary();renderSaved();renderMasters()}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function attr(s){return esc(s).replace(/`/g,"&#96;")}
function csvCell(v){return '"'+String(v??"").replace(/"/g,'""')+'"'}
async function download(name,content,type="text/csv;charset=utf-8"){
  // iPad/iPhone・Androidでは共有シートを開き、「ファイルに保存」など保存先を選べるようにする
  const blob=new Blob([type.startsWith("text/csv")?"\ufeff":"",content],{type});
  try{
    const file=new File([blob],name,{type});
    if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){
      await navigator.share({files:[file],title:name});
      return;
    }
  }catch(err){
    // ユーザーが共有シートを閉じた場合は、意図しない再ダウンロードをしない
    if(err&&err.name==="AbortError")return;
    console.warn("共有シートを利用できないため通常のダウンロードに切り替えます",err);
  }
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}

// 写真・調査情報をまとめたZIPをブラウザ内で作成する（外部ライブラリ不要）
function zipCrc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++){
    crc^=bytes[i];
    for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
function zipU16(n){return [n&255,(n>>>8)&255]}
function zipU32(n){return [n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255]}
function zipDosDate(d=new Date()){
  const year=Math.max(1980,d.getFullYear());
  return {time:(d.getHours()<<11)|(d.getMinutes()<<5)|Math.floor(d.getSeconds()/2),date:((year-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate()};
}
function dataUrlBytes(dataUrl){
  const m=String(dataUrl||"").match(/^data:([^;,]+)?;base64,([\s\S]*)$/);
  if(!m)throw new Error("写真データを読み取れませんでした。");
  const binary=atob(m[2]),bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  const mime=m[1]||"image/jpeg";
  const ext=mime.includes("png")?"png":mime.includes("webp")?"webp":mime.includes("gif")?"gif":"jpg";
  return {bytes,ext};
}
function makeStoredZip(files){
  const enc=new TextEncoder(),localParts=[],centralParts=[];let offset=0;
  const dt=zipDosDate();
  for(const file of files){
    const name=enc.encode(file.name),data=file.bytes,crc=zipCrc32(data);
    const local=[0x50,0x4b,0x03,0x04,...zipU16(20),...zipU16(0x0800),...zipU16(0),...zipU16(dt.time),...zipU16(dt.date),...zipU32(crc),...zipU32(data.length),...zipU32(data.length),...zipU16(name.length),...zipU16(0),...name];
    localParts.push(new Uint8Array(local),data);
    const central=[0x50,0x4b,0x01,0x02,...zipU16(20),...zipU16(20),...zipU16(0x0800),...zipU16(0),...zipU16(dt.time),...zipU16(dt.date),...zipU32(crc),...zipU32(data.length),...zipU32(data.length),...zipU16(name.length),...zipU16(0),...zipU16(0),...zipU16(0),...zipU16(0),...zipU32(0),...zipU32(offset),...name];
    centralParts.push(new Uint8Array(central));
    offset+=local.length+data.length;
  }
  const centralSize=centralParts.reduce((n,x)=>n+x.length,0);
  const end=new Uint8Array([0x50,0x4b,0x05,0x06,...zipU16(0),...zipU16(0),...zipU16(files.length),...zipU16(files.length),...zipU32(centralSize),...zipU32(offset),...zipU16(0)]);
  return new Blob([...localParts,...centralParts,end],{type:"application/zip"});
}
async function downloadBlobFile(name,blob){
  try{
    const file=new File([blob],name,{type:blob.type||"application/octet-stream"});
    if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){
      await navigator.share({files:[file],title:name});return;
    }
  }catch(err){
    if(err&&err.name==="AbortError")return;
    console.warn("共有シートを利用できないため通常ダウンロードに切り替えます",err);
  }
  const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
}
async function exportPhotoZip(){
  const button=$("exportPhotoZip");if(button)button.disabled=true;
  try{
    const files=[],photoRows=[["調査票名","調査地点","調査日","写真種別","生物名","環境名","緯度","経度","測位精度(m)","GPS取得日時","写真メモ","写真ファイル","写真登録日時"]];
    const envRows=[["調査票名","調査地点","調査日","環境名","記録番号","緯度","経度","測位精度(m)","GPS取得日時","環境写真枚数"]];
    let totalPhotos=0;
    for(const survey of db.surveys){
      const points=ensureEnvironmentPoints(survey);
      const surveyFolder=safeFilePart(surveyDisplayLabel(survey))+"_"+safeFilePart(survey.id||"survey");
      points.forEach((point,i)=>envRows.push([surveyDisplayLabel(survey),survey.location,survey.date,point.name,i+1,point.latitude,point.longitude,point.accuracy,point.capturedAt,(point.photos||[]).length]));
      for(let pi=0;pi<points.length;pi++){
        const point=points[pi];
        for(let j=0;j<(point.photos||[]).length;j++){
          const photo=point.photos[j],decoded=dataUrlBytes(photo.data);
          const filename=`環境写真/${surveyFolder}/${safeFilePart(survey.location||"地点未設定")}_${safeFilePart(point.name||"環境")}_${String(j+1).padStart(2,"0")}.${decoded.ext}`;
          files.push({name:filename,bytes:decoded.bytes});totalPhotos++;
          photoRows.push([surveyDisplayLabel(survey),survey.location,survey.date,"環境", "",point.name,point.latitude,point.longitude,point.accuracy,point.capturedAt,"",filename,photo.addedAt||""]);
        }
      }
      for(const fish of (survey.fish||[])){
        for(let j=0;j<(fish.photos||[]).length;j++){
          const photo=fish.photos[j],decoded=dataUrlBytes(photo.data);
          const point=points.find(p=>p.id===photo.environmentPointId);
          const filename=`生物写真/${surveyFolder}/${safeFilePart(survey.location||"地点未設定")}_${safeFilePart(fish.name||"生物")}_${String(j+1).padStart(2,"0")}.${decoded.ext}`;
          files.push({name:filename,bytes:decoded.bytes});totalPhotos++;
          photoRows.push([surveyDisplayLabel(survey),survey.location,survey.date,"生物",fish.name,point?.name||"",point?.latitude??"",point?.longitude??"",point?.accuracy??"",point?.capturedAt||"",photo.memo||"",filename,photo.addedAt||""]);
        }
      }
    }
    if(!totalPhotos){alert("一括出力できる生物写真・環境写真がまだありません。");return;}
    const csv=(rows)=>new TextEncoder().encode("\ufeff"+rows.map(r=>r.map(csvCell).join(",")).join("\r\n"));
    files.push({name:"写真一覧.csv",bytes:csv(photoRows)});
    files.push({name:"環境記録一覧.csv",bytes:csv(envRows)});
    const readme=`魚類調査アプリ 写真一括出力\r\n\r\n生物写真フォルダ：魚種ごとの写真です。写真一覧.csvの「写真ファイル」で対応する記録を確認できます。\r\n環境写真フォルダ：環境記録に登録した写真です。\r\n写真一覧.csv：写真ごとの調査地点・調査日・生物名・採取環境・GPS・メモを記録しています。\r\n環境記録一覧.csv：全調査の環境記録とGPS情報を記録しています。\r\n\r\n写真はアプリ内で保存された圧縮画像です。元のカメラロール画像を変更するものではありません。\r\n`;
    files.push({name:"README.txt",bytes:new TextEncoder().encode(readme)});
    const blob=makeStoredZip(files);
    const date=localDateValue();
    await downloadBlobFile(`魚類調査写真一式_${date}.zip`,blob);
  }catch(err){console.error(err);alert("ZIPを作成できませんでした。写真の枚数・容量を減らして再度お試しください。\n"+(err?.message||""));}
  finally{if(button)button.disabled=false;}
}

async function exportSummary(){
  if(!db.surveys.length){alert("保存済み調査がありません");return}
  const rows=[["調査票名","調査地点","調査日","開始時刻","終了時刻","天候","気温(℃)","水温(℃)","備考","魚種名","体長記録数","体長単位","追加個体数","合計個体数"]];
  db.surveys.forEach(s=>(s.fish||[]).forEach(f=>{const n=(f.lengths||[]).filter(v=>v!==""&&v!==null&&v!==undefined).length,ex=Number(f.extra)||0;rows.push([surveyDisplayLabel(s),s.location,s.date,s.startTime,s.endTime,s.weather,s.airTemp,s.waterTemp,s.notes,f.name,n,f.unit,ex,n+ex])}));
  await download("魚種別集計_全調査データ.csv",rows.map(r=>r.map(csvCell).join(",")).join("\r\n"))
}
async function exportLengths(){
  if(!db.surveys.length){alert("保存済み調査がありません");return}
  const rows=[["調査票名","調査地点","調査日","開始時刻","終了時刻","天候","気温(℃)","水温(℃)","備考","魚種名","個体番号","体長","単位"]];
  db.surveys.forEach(s=>(s.fish||[]).forEach(f=>{let individualNo=0;(f.lengths||[]).forEach(v=>{if(v!==""&&v!==null&&v!==undefined){individualNo++;rows.push([surveyDisplayLabel(s),s.location,s.date,s.startTime,s.endTime,s.weather,s.airTemp,s.waterTemp,s.notes,f.name,individualNo,v,f.unit])}})}));
  await download("体長個票_全調査データ.csv",rows.map(r=>r.map(csvCell).join(",")).join("\r\n"))
}
function parseCsv(text){const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).filter(x=>x.trim());return lines.map(line=>{let out=[],cur="",q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&q&&line[i+1]==='"'){cur+='"';i++}else if(c==='"')q=!q;else if(c===","&&!q){out.push(cur);cur=""}else cur+=c}out.push(cur);return out})}
async function decodeCsvFile(file){
  const bytes=new Uint8Array(await file.arrayBuffer());
  // BOMがある場合は文字コードを明示して読み込む
  if(bytes.length>=3&&bytes[0]===0xEF&&bytes[1]===0xBB&&bytes[2]===0xBF)
    return {text:new TextDecoder("utf-8").decode(bytes),encoding:"UTF-8"};
  if(bytes.length>=2&&bytes[0]===0xFF&&bytes[1]===0xFE)
    return {text:new TextDecoder("utf-16le").decode(bytes),encoding:"UTF-16LE"};
  if(bytes.length>=2&&bytes[0]===0xFE&&bytes[1]===0xFF)
    return {text:new TextDecoder("utf-16be").decode(bytes),encoding:"UTF-16BE"};
  // BOMなしは、まずUTF-8として厳密に判定。失敗したらShift-JISで読む
  try{return {text:new TextDecoder("utf-8",{fatal:true}).decode(bytes),encoding:"UTF-8"};}
  catch(e){
    try{return {text:new TextDecoder("shift_jis").decode(bytes),encoding:"Shift-JIS"};}
    catch(err){throw new Error("CSVの文字コードを判別できませんでした。UTF-8またはShift-JISで保存してください。");}
  }
}
async function importFile(file,target,mode){if(!file)return;try{const decoded=await decodeCsvFile(file);const rows=parseCsv(decoded.text);let names=rows.map(r=>(r[0]||"").trim()).filter(Boolean);if(names.length&&["生物名","魚種名","種名","地点名","name"].includes(names[0].toLowerCase()))names.shift();names=[...new Set(names)];if(target==="fish"){if(mode==="replace"&&!confirm("魚類マスターをCSVの内容に置き換えます。よろしいですか？"))return;db.fishMaster=mode==="replace"?names:[...new Set([...db.fishMaster,...names])]}else{db.locations=[...new Set([...db.locations,...names])]};persist("CSVを取り込みました（"+decoded.encoding+"）");renderMasters();renderFishCandidates();alert(names.length+"件を読み込みました。文字コード："+decoded.encoding)}catch(e){alert("CSVを読み込めませんでした。\n"+e.message)}}
async function backup(){
  try{
    // 先行する自動保存をすべて完了させてから、最新データを読み出す。
    await persistQueue;
    const snapshot=JSON.parse(JSON.stringify(db));
    const photos=[];
    for(const survey of snapshot.surveys||[]){
      for(const point of survey.environmentPoints||[])for(const photo of point.photos||[])photos.push(photo);
      for(const fish of survey.fish||[])for(const photo of fish.photos||[])photos.push(photo);
    }
    const photoDb=await openPhotoDb();
    for(const photo of photos){
      if(!photo.id)photo.id=uid();
      if(!photo.data){
        const record=await new Promise((resolve,reject)=>{
          const tx=photoDb.transaction("photos","readonly");
          const req=tx.objectStore("photos").get(photo.id);
          req.onsuccess=()=>resolve(req.result||null);
          req.onerror=()=>reject(req.error||new Error("写真データを読み出せませんでした。"));
        });
        if(record?.blob)photo.data=await blobToDataUrl(record.blob);
      }
      if(typeof photo.data!=="string"||!photo.data.startsWith("data:image/")){
        throw new Error("写真データを取得できませんでした。写真を含む完全なバックアップを作成できません。");
      }
    }
    await download("魚類調査バックアップ_"+new Date().toISOString().slice(0,10)+".json",JSON.stringify(snapshot,null,2),"application/json");
    $("saveStatus").textContent="写真を含むバックアップを作成しました。";
  }catch(e){
    console.error("バックアップに失敗しました",e);
    alert("バックアップを作成できませんでした。\n"+(e.message||"保存データを確認してください。"));
  }
}
async function restore(file){
  if(!file)return;
  try{
    // 進行中の自動保存を止めてから復元に入る。
    await persistQueue;
    const text=await file.text();
    const x=JSON.parse(text);
    if(!x||!Array.isArray(x.surveys)||!Array.isArray(x.fishMaster)||!Array.isArray(x.locations)){
      throw new Error("バックアップの形式が正しくありません。");
    }
    const photos=[];
    for(const survey of x.surveys){
      if(!survey||typeof survey!=="object")throw new Error("調査データの形式が正しくありません。");
      for(const point of survey.environmentPoints||[])for(const photo of point.photos||[])photos.push(photo);
      for(const fish of survey.fish||[])for(const photo of fish.photos||[])photos.push(photo);
    }
    const photoRecords=[];
    for(const photo of photos){
      if(!photo||typeof photo!=="object")throw new Error("写真データの形式が正しくありません。");
      if(!photo.id)photo.id=uid();
      if(typeof photo.data!=="string"||!photo.data.startsWith("data:image/")){
        throw new Error("バックアップ内に画像データがない写真があります。現在のデータは変更していません。");
      }
      const blob=await dataUrlToBlob(photo.data);
      if(!blob.type.startsWith("image/"))throw new Error("画像データを読み取れませんでした。");
      photoRecords.push({id:photo.id,blob,mime:blob.type||"image/jpeg"});
    }
    if(!confirm("現在の端末内データをバックアップ内容で置き換えます。先に現在のデータをバックアップしましたか？"))return;

    // 写真DBを1トランザクションで置換し、完了イベントまで待つ。
    const photoDb=await openPhotoDb();
    const previousPhotoRecords=await new Promise((resolve,reject)=>{
      const tx=photoDb.transaction("photos","readonly");
      const req=tx.objectStore("photos").getAll();
      req.onsuccess=()=>resolve(req.result||[]);
      req.onerror=()=>reject(req.error||new Error("現在の写真データを確認できませんでした。"));
    });
    const previousDb=db;
    const previousStorage=localStorage.getItem(KEY);

    await photoTransaction("readwrite",store=>{
      store.clear();
      for(const record of photoRecords)store.put(record);
    });

    db=x;
    persistedPhotoData.clear();
    for(const photo of photos)persistedPhotoData.set(photo.id,photo.data);
    selectedFish=null;

    // 写真の保存完了後に調査データを保存し、保存結果も照合する。
    await persist("バックアップを復元しました");
    const saved=JSON.parse(localStorage.getItem(KEY)||"null");
    const expected=JSON.parse(JSON.stringify(db));
    for(const survey of expected.surveys||[]){
      for(const point of survey.environmentPoints||[])for(const photo of point.photos||[])delete photo.data;
      for(const fish of survey.fish||[])for(const photo of fish.photos||[])delete photo.data;
    }
    if(!saved||JSON.stringify(saved)!==JSON.stringify(expected)){
      // 調査データの保存に失敗した場合は、写真DBとメモリ上のデータを復元前に戻す。
      await photoTransaction("readwrite",store=>{
        store.clear();
        for(const record of previousPhotoRecords)store.put(record);
      });
      db=previousDb;
      persistedPhotoData.clear();
      eachPhoto(photo=>{if(photo.data)persistedPhotoData.set(photo.id,photo.data)});
      if(previousStorage===null)localStorage.removeItem(KEY);
      else localStorage.setItem(KEY,previousStorage);
      throw new Error("調査データを端末内に保存できなかったため、復元を取り消しました。空き容量やブラウザの保存設定を確認してください。");
    }
    renderAll();
    alert("復元しました。調査データと写真の保存が完了しています。");
  }catch(e){
    console.error("バックアップの復元に失敗しました",e);
    alert("バックアップを復元できませんでした。\n"+(e.message||"ファイルの内容を確認してください。"));
  }finally{
    const input=$("restoreFile");
    if(input)input.value="";
  }
}
document.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>showTab(b.dataset.tab));
["surveyDate","startTime","endTime","weather","airTemp","waterTemp","notes"].forEach(id=>$(id).addEventListener("change",saveFields));
$("setStartNow").onclick=()=>{$("startTime").value=localTimeValue();saveFields();};
$("setEndNow").onclick=()=>{$("endTime").value=localTimeValue();saveFields();};
$("locationInput").addEventListener("change",switchLocation);
$("newSurvey").onclick=()=>{saveFields();trimSurveyLengthSlots(current());newSurvey()};
$("organizeLengths").onclick=()=>{const s=current();if(!s)return;trimSurveyLengthSlots(s);renderFish();renderSummary();persist("体長欄を整理しました");};
$("fishSearch").oninput=renderFishCandidates;
$("unit").onchange=()=>{const f=current()?.fish.find(x=>x.id===selectedFish);if(!f)return;if(f.lengths.some(v=>v!==""&&v!==null)&&!confirm("入力済みの体長数値は換算せず、単位だけ変更します。よろしいですか？")){$("unit").value=f.unit;return}f.unit=$("unit").value;persist("単位を保存しました")};
$("extraCount").onchange=()=>{const f=current()?.fish.find(x=>x.id===selectedFish);if(!f)return;let v=Number($("extraCount").value);if(!Number.isInteger(v)||v<0){alert("0以上の整数を入力してください");$("extraCount").value=f.extra||0;return}f.extra=v;updateFishStats();renderFish();renderSummary();persist()};
$("addLengths").onclick=()=>{const f=current()?.fish.find(x=>x.id===selectedFish);if(!f)return;if(f.lengths.length===0)f.lengths=Array(10).fill("");else f.lengths.push(...Array(10).fill(""));renderEditor();persist("体長入力欄を10個追加しました")};
$("removeFish").onclick=()=>{const s=current(),i=s.fish.findIndex(x=>x.id===selectedFish);if(i<0)return;if(!confirm("この調査の魚種記録を削除します。入力済みの体長・個体数も削除されます。よろしいですか？"))return;s.fish.splice(i,1);selectedFish=null;renderFish();renderSummary();persist()};
$("addLocation").onclick=()=>{const v=$("newLocationName").value.trim();if(!v)return;if(!db.locations.includes(v))db.locations.push(v);$("newLocationName").value="";persist();renderMasters()};
$("addFishMaster").onclick=()=>{const v=$("newFishName").value.trim();if(!v)return;if(!db.fishMaster.includes(v))db.fishMaster.push(v);$("newFishName").value="";persist();renderMasters();renderFishCandidates()};
$("locationCsv").onchange=e=>importFile(e.target.files[0],"location","append");
$("fishCsv").onchange=e=>{pendingCsv=e.target.files[0]};
$("importAppend").onclick=()=>importFile(pendingCsv,"fish","append");
$("importReplace").onclick=()=>importFile(pendingCsv,"fish","replace");
$("addEnvironmentPoint").onclick=()=>{$("environmentPointForm").classList.remove("hidden");$("environmentName").focus();$("gpsStatus").textContent="環境名を入力し、現在地を取得してください。";};
$("cancelEnvironmentPoint").onclick=()=>{$("environmentPointForm").classList.add("hidden");$("environmentName").value="";};
$("captureEnvironmentPoint").onclick=captureEnvironmentPoint;
$("saveEnvironmentNameOnly").onclick=saveEnvironmentNameOnly;
$("exportSummary").onclick=exportSummary;$("exportLengths").onclick=exportLengths;$("exportEnvironmentPoints").onclick=exportEnvironmentPoints;$("exportPhotoZip").onclick=exportPhotoZip;$("backupNow").onclick=backup;
$("restoreBtn").onclick=()=>$("restoreFile").click();$("restoreFile").onchange=e=>{if(e.target.files[0])restore(e.target.files[0])};
// キーボード操作で入力を終えたとき、次の未入力欄へ移動する。
// Enterを送らないiOS/iPadOS等では、キーボード操作によるフォーカス離脱も検知する。
// 画面をタップして別欄を選んだ場合は自動移動させない。
let lastFieldPointerAt=0,lastFieldPointerTarget=null;
function rememberFieldPointer(event){lastFieldPointerAt=Date.now();lastFieldPointerTarget=event.target;}
document.addEventListener("pointerdown",rememberFieldPointer,true);
document.addEventListener("touchstart",rememberFieldPointer,{capture:true,passive:true});
document.addEventListener("focusin",event=>{
  if(lastFieldPointerTarget===event.target||lastFieldPointerTarget?.contains?.(event.target))lastFieldPointerAt=0;
},true);
function nextBlankFieldAfter(el){
  const fields=[...document.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]),select')].filter(x=>!x.disabled&&!x.readOnly&&x.getClientRects().length>0);
  const index=fields.indexOf(el);
  return index<0?null:fields.slice(index+1).find(x=>x instanceof HTMLSelectElement?!x.value:!String(x.value??"").trim())||null;
}
function nextBlankLengthAfter(el,f){
  const inputs=[...document.querySelectorAll("[data-length]")],index=inputs.indexOf(el);
  return index<0?null:inputs.slice(index+1).find(x=>!String(f.lengths[Number(x.dataset.length)]??"").trim())||null;
}
document.addEventListener("keydown",event=>{
  const el=event.target;
  if(event.key!=="Enter"||!(el instanceof HTMLInputElement))return;
  if(el.matches('[data-length],#fishSearch,[type="file"],[type="button"],[type="submit"],[type="checkbox"],[type="radio"]'))return;
  if(el.disabled||el.readOnly||el.type==="hidden")return;
  const next=nextBlankFieldAfter(el);
  if(next){event.preventDefault();next.focus();}
});
// ソフトウェアキーボードの表示・非表示をVisualViewportで検知する。
// iOS/iPadOSの「完了」でフォーカスが残る場合も、キーボードが閉じた時点で次欄へ進める。
(()=>{
  const viewport=window.visualViewport;
  if(!viewport)return;
  let focusedField=null,focusedFish=null,maxHeight=viewport.height,keyboardWasOpen=false;
  function isEditableField(el){
    return el instanceof HTMLInputElement &&
      !el.matches('#fishSearch,[type="file"],[type="button"],[type="submit"],[type="checkbox"],[type="radio"],[type="hidden"]') &&
      !el.disabled&&!el.readOnly;
  }
  document.addEventListener("focusin",event=>{
    if(!isEditableField(event.target)){focusedField=null;focusedFish=null;keyboardWasOpen=false;maxHeight=viewport.height;return;}
    focusedField=event.target;
    focusedFish=focusedField.matches("[data-length]")?current()?.fish.find(x=>x.id===selectedFish):null;
    maxHeight=Math.max(viewport.height,window.innerHeight||0);
    keyboardWasOpen=false;
  },true);
  viewport.addEventListener("resize",()=>{
    if(!focusedField||!focusedField.isConnected)return;
    const active=document.activeElement;
    if(active!==focusedField){
      if(active&&active!==document.body&&active!==document.documentElement)return;
      if(Date.now()-lastFieldPointerAt<700)return;
    }
    const h=viewport.height;
    if(h>maxHeight)maxHeight=h;
    if(maxHeight-h>110){keyboardWasOpen=true;return;}
    if(keyboardWasOpen&&h>=maxHeight-80){
      keyboardWasOpen=false;
      const el=focusedField,f=focusedFish;
      if(el.matches("[data-length]")&&f&&!saveLengthInput(el,f))return;
      const next=el.matches("[data-length]")&&f?nextBlankLengthAfter(el,f):nextBlankFieldAfter(el);
      focusedField=null;focusedFish=null;
      if(next)requestAnimationFrame(()=>next.focus({preventScroll:false}));
    }
  });
})();
// iOS/iPadOSの「完了」など、Enterイベントを発生させずにキーボードを閉じる操作への対応。
document.addEventListener("focusout",event=>{
  const el=event.target;
  if(!(el instanceof HTMLInputElement)||el.matches('#fishSearch,[type="file"],[type="button"],[type="submit"],[type="checkbox"],[type="radio"]'))return;
  if(el.disabled||el.readOnly||el.type==="hidden")return;
  const isLength=el.matches("[data-length]");
  const f=isLength?current()?.fish.find(x=>x.id===selectedFish):null;
  if(isLength&&f&&!saveLengthInput(el,f))return;
  window.setTimeout(()=>{
    // タップで別欄へ移動した場合や、ブラウザが既に次欄へ移動した場合は何もしない。
    if(Date.now()-lastFieldPointerAt<700)return;
    const active=document.activeElement;
    if(active&&active!==document.body&&active!==document.documentElement)return;
    const next=isLength&&f?nextBlankLengthAfter(el,f):nextBlankFieldAfter(el);
    if(next)next.focus();
  },80);
},true);
(async()=>{await load();if(!db.currentId||!db.surveys.some(s=>s.id===db.currentId))newSurvey();else renderAll();})();
if("serviceWorker" in navigator && location.protocol.startsWith("http"))navigator.serviceWorker.register("./sw.js").catch(()=>{});
