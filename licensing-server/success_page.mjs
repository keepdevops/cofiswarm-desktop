// Presentation layer: the post-purchase page. It polls /key, because the webhook
// that issues the key may not have landed the instant Stripe redirects here.
export const successPage = `<!doctype html><meta charset=utf8><h2>Thank you — your license</h2>
<p>Key (run <code>matrix activate &lt;key&gt;</code>):</p><pre id=k>loading…</pre>
<p><a id=d href="#">Download</a></p>
<script>
// Poll /key: the webhook that issues it may not have landed the instant we redirect.
(async function poll(){
  const sid=new URLSearchParams(location.search).get('session_id');
  for(let i=0;i<20;i++){
    try{
      const d=await fetch('/key?session_id='+sid).then(r=>r.json());
      if(d.key){k.textContent=d.key;if(d.download)document.getElementById('d').href=d.download;return;}
    }catch(e){console.error('key fetch failed',e);}
    await new Promise(r=>setTimeout(r,1000));
  }
  k.textContent='Key not ready yet — please refresh this page.';
})();
</script>`;
