package br.com.zypay.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import android.webkit.*
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors

private const val ORIGIN=Policy.ORIGIN
private const val START=Policy.START
private const val CAMERA=1
private const val PICK=2
private const val SAVE=3
private const val UNLOCK=4
private const val NOTIFY=5

class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var inventory: JSONObject
    private lateinit var release: String
    private var channel: WebMessagePort?=null
    private var camera: PermissionRequest?=null
    private var picker: ValueCallback<Array<Uri>>?=null
    private val io=Executors.newSingleThreadExecutor()
    private val vault=Executors.newSingleThreadExecutor()
    private val guard by lazy { DeviceGuard(this,UNLOCK) }
    private var shield: View?=null
    private val lockState=LockMachine()
    private val locked get()=lockState.locked
    private var session=false
    private var askedNotify=false
    private val alertTimes=ArrayList<Long>()
    private val adapter by lazy { NfcAdapter.getDefaultAdapter(this) }
    @Volatile private var tagJob: Pair<String,String>?=null
    private var saveId: String?=null
    private var expected=0L
    private var remaining=0L
    private var output: OutputStream?=null
    @Volatile private var token=""
    private var updater: Updater?=null
    private var lastUpdateCheck=0L
    private var update: Policy.Update?=null
    private var dismissedUpdate=0
    private var updateBar: View?=null
    private var updateText: TextView?=null
    private var updateAction: Button?=null
    // APK novo já baixado e com SHA-256 conferido, pronto para o instalador do Android.
    private var ready: java.io.File?=null
    private var installing=false
    private var askedInstall=false
    private var background=false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (android.os.Build.VERSION.SDK_INT>=31) runCatching { window.setHideOverlayWindows(true) }
        WebView.setWebContentsDebuggingEnabled(false)
        val engine=WebView.getCurrentWebViewPackage()
        if(!Policy.webViewSupported(engine?.versionName)) return outdated(engine?.packageName)
        val bundle=JSONObject(assets.open("zy-version.json").bufferedReader().use { it.readText() })
        inventory=bundle.getJSONObject("assets")
        release=bundle.getString("release")
        check(Policy.isRelease(release) && inventory.getString("p2p/release.json")==release)
        web=WebView(this)
        web.filterTouchesWhenObscured=true
        // Impede que serviços de preenchimento automático leiam senhas e chaves digitadas no WebView.
        web.importantForAutofill=View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        web.setBackgroundColor(Color.rgb(247,246,252))
        // Mantém o renderizador com prioridade alta mesmo fora da tela, para a rede e os pagamentos seguirem.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT,false)
        with(web.settings) {
            javaScriptEnabled=true
            domStorageEnabled=true
            allowFileAccess=false
            allowContentAccess=false
            mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically=false
            setSupportMultipleWindows(false)
            setGeolocationEnabled(false)
            safeBrowsingEnabled=true
            cacheMode=WebSettings.LOAD_NO_CACHE
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false)
        web.webViewClient=object:WebViewClient(){
            override fun onPageStarted(view:WebView,url:String,favicon:android.graphics.Bitmap?) {
                channel?.close()
                channel=null
                camera?.deny()
                camera=null
                stopNfc()
            }
            override fun shouldOverrideUrlLoading(view:WebView,r:WebResourceRequest):Boolean =
                !Policy.navigationAllowed(r.url.toString(),r.isForMainFrame)
            override fun shouldInterceptRequest(view:WebView,r:WebResourceRequest):WebResourceResponse? {
                val url=r.url
                val route=Policy.route(url.scheme,url.host,url.authority,url.encodedPath,url.query,r.method,
                    r.isForMainFrame,url.toString()) { inventory.has(it) }
                val path=when(route) {
                    is Policy.Route.Asset -> route.path
                    Policy.Route.Network -> return null
                    Policy.Route.Deny -> return denied()
                }
                return runCatching {
                    val data=assets.open(path).use { it.readBytes() }
                    val hash=MessageDigest.getInstance("SHA-256").digest(data).joinToString(""){ "%02x".format(it) }
                    check(MessageDigest.isEqual(hash.toByteArray(),inventory.getString(path).toByteArray()))
                    val mime=Policy.mime(path)
                    WebResourceResponse(mime,if(mime.startsWith("image/")) null else "UTF-8",200,"OK",
                        mapOf("X-Content-Type-Options" to "nosniff","Cache-Control" to "no-store",
                            "Content-Security-Policy" to "frame-ancestors 'none'; frame-src 'none'"),
                        ByteArrayInputStream(data))
                }.getOrElse { denied() }
            }
            override fun onPageFinished(view:WebView,url:String) {
                if(url!=START || view.url!=START || channel!=null) return
                val pair=view.createWebMessageChannel()
                channel=pair[0]
                pair[0].setWebMessageCallback(object:WebMessagePort.WebMessageCallback() {
                    override fun onMessage(port:WebMessagePort,msg:WebMessage){
                        if (port!==channel || view.url!=START) return
                        val raw=msg.data?:return
                        if(raw.length<=Policy.MAX_MESSAGE) runCatching { handle(JSONObject(raw)) }
                    }
                })
                view.postWebMessage(WebMessage("zy-native",arrayOf(pair[1])),Uri.parse(ORIGIN))
            }
            // Uma falha do renderizador não derruba o aplicativo: a atividade é recriada e bloqueada.
            override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean {
                channel?.close();channel=null
                if(view===web) recreate()
                return true
            }
        }
        web.webChromeClient=object:WebChromeClient(){
            override fun onPermissionRequest(r:PermissionRequest) {
                if (locked || r.origin.toString().trimEnd('/')!=ORIGIN || web.url!=START || camera!=null ||
                    !r.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))) return r.deny()
                if(checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) r.grant(r.resources)
                else { camera=r;requestPermissions(arrayOf(Manifest.permission.CAMERA),CAMERA) }
            }
            override fun onPermissionRequestCanceled(r:PermissionRequest) { if(camera===r) camera=null }
            override fun onShowFileChooser(view:WebView,callback:ValueCallback<Array<Uri>>,params:FileChooserParams):Boolean {
                if(locked || view.url!=START || picker!=null) return false
                picker=callback
                return try {
                    startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        type="*/*";addCategory(Intent.CATEGORY_OPENABLE)
                    },PICK)
                    true
                } catch(_:Exception){picker=null;false}
            }
        }
        val root=FrameLayout(this)
        root.addView(web)
        shield=lockScreen().also { root.addView(it) }
        updateBar=updateBanner().also {
            root.addView(it,FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM).apply { setMargins(dp(12),0,dp(12),dp(84)) })
        }
        updater=Updater(installedVersion())
        SelfUpdate.clearNotice(this)
        SelfUpdate.listener={ runOnUiThread { if(!isDestroyed) installStatus() } }
        setContentView(fitSystemBars(root))
        web.loadUrl(START)
        if(!guard.secure) Toast.makeText(this,"Configure um bloqueio de tela no Android para proteger a carteira.",Toast.LENGTH_LONG).show()
    }
    // No Android 15 (alvo 35) a janela ocupa a tela inteira. O WebView ignora o próprio padding, então o
    // recuo das barras de status e navegação, do recorte da câmera e do teclado vai no contêiner.
    private fun fitSystemBars(root:android.view.ViewGroup):android.view.ViewGroup {
        root.setBackgroundColor(Color.rgb(247,246,252))
        // Antes do 15 o sistema já recua o conteúdo e o adjustResize trata o teclado: aplicar aqui dobraria o recuo.
        if (android.os.Build.VERSION.SDK_INT>=35) {
            window.insetsController?.setSystemBarsAppearance(
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS)
            root.setOnApplyWindowInsetsListener { view,insets ->
                val v=insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                view.setPadding(v.left,v.top,v.right,v.bottom)
                WindowInsets.CONSUMED
            }
            root.requestApplyInsets()
        }
        return root
    }
    private fun outdated(engine:String?) {
        setContentView(fitSystemBars(FrameLayout(this).apply { addView(message("Atualize o Android System WebView para usar o Zypay com segurança.","Atualizar") {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW,Uri.parse("market://details?id="+(engine?:"com.google.android.webview")))) }
        }) }))
    }
    private fun message(text:String,action:String,onClick:()->Unit)=LinearLayout(this).apply {
        orientation=LinearLayout.VERTICAL
        gravity=Gravity.CENTER
        setBackgroundColor(Color.rgb(247,246,252))
        setPadding(64,64,64,64)
        filterTouchesWhenObscured=true
        addView(TextView(this@MainActivity).apply { this.text=text;textSize=18f;gravity=Gravity.CENTER;setTextColor(Color.rgb(30,30,50)) })
        addView(Button(this@MainActivity).apply { this.text=action;setOnClickListener { onClick() } })
    }
    private fun dp(v:Int)=(v*resources.displayMetrics.density).toInt()
    @Suppress("DEPRECATION")
    private fun installedVersion():Long = runCatching {
        val info=packageManager.getPackageInfo(packageName,0)
        if(android.os.Build.VERSION.SDK_INT>=28) info.longVersionCode else info.versionCode.toLong()
    }.getOrDefault(Long.MAX_VALUE)
    // Aviso de versão nova do APK, no mesmo estilo do aviso da PWA. O app baixa a versão nova sozinho e a
    // instala sozinho fora da tela (ver Policy.autoInstall); o aviso só aparece quando falta algo do usuário
    // ou para instalar na hora. Sem o SHA-256 do GitHub, "Atualizar" abre o download no navegador como antes.
    // O Android instala por cima, mantendo os dados, porque a chave de assinatura é a mesma.
    private fun updateBanner()=LinearLayout(this).apply {
        orientation=LinearLayout.HORIZONTAL
        gravity=Gravity.CENTER_VERTICAL
        visibility=View.GONE
        isClickable=true
        filterTouchesWhenObscured=true
        elevation=dp(6).toFloat()
        setPadding(dp(14),dp(10),dp(8),dp(10))
        background=GradientDrawable().apply { cornerRadius=dp(12).toFloat();setColor(Color.rgb(79,14,198)) }
        updateText=TextView(this@MainActivity).apply {
            text="Nova versão do Zypay disponível."
            textSize=14f
            setTextColor(Color.WHITE)
            setTypeface(typeface,android.graphics.Typeface.BOLD)
        }
        addView(updateText,LinearLayout.LayoutParams(0,LinearLayout.LayoutParams.WRAP_CONTENT,1f))
        addView(TextView(this@MainActivity).apply {
            text="Depois"
            textSize=14f
            setTextColor(Color.WHITE)
            setPadding(dp(10),dp(10),dp(10),dp(10))
            setOnClickListener { dismissedUpdate=update?.version?:0;hideUpdate() }
        })
        updateAction=Button(this@MainActivity).apply {
            text="Atualizar"
            isAllCaps=false
            setTextColor(Color.rgb(79,14,198))
            setTypeface(typeface,android.graphics.Typeface.BOLD)
            background=GradientDrawable().apply { cornerRadius=dp(10).toFloat();setColor(Color.WHITE) }
            minHeight=dp(40);minimumHeight=dp(40)
            setPadding(dp(16),0,dp(16),0)
            setOnClickListener { updateTapped() }
        }
        addView(updateAction,LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT,dp(40)))
    }
    private fun checkUpdate() {
        val now=SystemClock.elapsedRealtime()
        if(!Policy.updateDue(lastUpdateCheck,now)) return
        lastUpdateCheck=now
        updater?.check { found -> runOnUiThread {
            if(isDestroyed || found==null) return@runOnUiThread
            update=found
            download(found)
        } }
    }
    private fun download(found:Policy.Update) {
        if(found.sha256==null || found.version==SelfUpdate.failed(this)) return showUpdate()
        if(ready?.name=="Zypay-"+found.version+".apk") return autoInstall()
        updater?.download(found,SelfUpdate.dir(this)) { file -> runOnUiThread {
            if(isDestroyed || update!=found) return@runOnUiThread
            ready=file?.takeIf { SelfUpdate.verify(this,it,found.version) }
            if(ready==null) file?.delete()
            autoInstall()
            showUpdate()
        } }
    }
    // Fora da tela e sem sessão aberta, instala sem perguntar nada (Android 12+ com a permissão concedida).
    private fun autoInstall() {
        val found=update?:return
        val file=ready?:return
        // Seletor de arquivo, câmera ou cópia de segurança em andamento também saem da tela: não interrompe.
        if(installing || SelfUpdate.confirm!=null || picker!=null || camera!=null || output!=null || saveId!=null) return
        if(!Policy.autoInstall(background,session,SelfUpdate.silent(this))) return
        installing=SelfUpdate.install(this,file,found.version,false)
    }
    private fun installStatus() {
        installing=false
        if(SelfUpdate.failed(this)==update?.version) ready=null
        val confirm=SelfUpdate.confirm
        // Pedido com o app aberto (Android 11 ou anterior, ou o sistema pediu confirmação): abre a tela do Android.
        if(confirm!=null && !background && !locked) {
            SelfUpdate.confirm=null
            runCatching { startActivity(confirm) }
        }
        showUpdate()
    }
    private fun showUpdate() {
        val found=update?:return
        if(locked) return
        val v="1.0."+found.version
        val (text,action)=when {
            SelfUpdate.confirm!=null -> "Versão $v pronta para instalar." to "Instalar"
            installing -> "Instalando a versão $v…" to null
            ready==null && found.sha256!=null && found.version!=SelfUpdate.failed(this) -> return
            ready==null -> "Nova versão do Zypay disponível ($v)." to "Atualizar"
            !SelfUpdate.allowed(this) -> "Versão $v baixada. Permita que o Zypay instale as atualizações sozinho." to "Permitir"
            !SelfUpdate.silent(this) -> "Versão $v baixada." to "Instalar"
            session -> "Versão $v baixada. Instala sozinha quando você sair da conta, ou agora." to "Instalar agora"
            else -> "Versão $v baixada. Instala sozinha quando você sair do app." to "Instalar agora"
        }
        // "Depois" só esconde avisos opcionais; a permissão de instalar aparece de novo na próxima versão.
        if(found.version==dismissedUpdate) return
        updateText?.text=text
        updateAction?.visibility=if(action==null) View.GONE else View.VISIBLE
        if(action!=null) updateAction?.text=action
        updateBar?.visibility=View.VISIBLE
    }
    private fun updateTapped() {
        val found=update?:return
        if(locked) return
        val confirm=SelfUpdate.confirm
        val file=ready
        when {
            confirm!=null -> { SelfUpdate.confirm=null;runCatching { startActivity(confirm) } }
            file==null -> openUpdate()
            !SelfUpdate.allowed(this) -> {
                askedInstall=true
                runCatching { startActivity(SelfUpdate.permissionIntent(this)) }
                    .onFailure { openUpdate() }
                Toast.makeText(this,"Ative \"Permitir desta fonte\" para o Zypay se atualizar sozinho.",Toast.LENGTH_LONG).show()
            }
            installing -> {}
            else -> {
                installing=SelfUpdate.install(this,file,found.version,true)
                if(!installing) openUpdate()
            }
        }
        showUpdate()
    }
    private fun hideUpdate() { updateBar?.visibility=View.GONE }
    private fun openUpdate() {
        val found=update?:return
        if(locked || !Policy.updateUrl(found.url)) return
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(found.url)).addCategory(Intent.CATEGORY_BROWSABLE))
            Toast.makeText(this,"Quando o download terminar, abra o arquivo e toque em Atualizar. Seus dados continuam no aparelho.",Toast.LENGTH_LONG).show()
        }.onFailure { Toast.makeText(this,"Não foi possível abrir o download da nova versão.",Toast.LENGTH_LONG).show() }
    }
    private fun lockScreen()=message("Zypay bloqueado","Desbloquear") { unlock() }.apply {
        visibility=View.GONE
        isClickable=true
    }
    // Esconde a carteira e exige biometria forte ou a credencial do aparelho.
    private fun lock() {
        if(!lockState.onResume(guard.prompting,::web.isInitialized && guard.secure)) return
        stopNfc()
        camera?.deny();camera=null
        web.visibility=View.INVISIBLE
        hideUpdate()
        shield?.visibility=View.VISIBLE
        unlock()
    }
    private fun unlock() {
        guard.authenticate("Desbloquear a carteira") { ok ->
            if(ok && !isDestroyed) {
                lockState.unlocked()
                shield?.visibility=View.GONE
                web.visibility=View.VISIBLE
                showUpdate()
            }
        }
    }
    private fun denied()=WebResourceResponse("text/plain","UTF-8",403,"Forbidden",emptyMap(),ByteArrayInputStream(byteArrayOf()))
    private fun tell(message:JSONObject) {
        runOnUiThread { if (!isDestroyed && web.url==START) channel?.postMessage(WebMessage(message.toString())) }
    }
    private fun reply(id:String,ok:Boolean,value:Any=true) =
        tell(JSONObject().put("id",id).put("ok",ok).put("value",value))
    private fun handle(msg:JSONObject) {
        val id=msg.getString("id")
        if (!Policy.isUuid(id)) return
        val data=msg.optString("data")
        try {
            val op=msg.getString("action")
            if(locked && Policy.needsUnlocked(op)) return reply(id,false,"locked")
            when(op){
                "capabilities" -> reply(id,true,JSONObject().put("nfc",adapter!=null).put("keystore",guard.secure))
                "external" -> {
                    val target=requireNotNull(Policy.externalTarget(data,release))
                    startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(target)).addCategory(Intent.CATEGORY_BROWSABLE))
                    reply(id,true)
                }
                "seal","open" -> keystore(id,op,JSONObject(data),true)
                "session" -> {setSession(requireNotNull(Policy.session(data)));reply(id,true)}
                "save" -> {
                    val size=requireNotNull(Policy.backupSize(data))
                    check(saveId==null && token.isEmpty())
                    expected=size
                    saveId=id
                    startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        type="application/octet-stream";addCategory(Intent.CATEGORY_OPENABLE)
                        putExtra(Intent.EXTRA_TITLE,"Zypay-backup.zypay")
                    },SAVE)
                }
                "sharePdf" -> {
                    val args=JSONObject(data)
                    val name=requireNotNull(Policy.pdfName(args.getString("name")))
                    val bytes=Base64.decode(args.getString("data"),Base64.NO_WRAP)
                    check(Policy.pdfBytes(bytes))
                    io.execute {
                        try {
                            val dir=ReceiptProvider.receiptDir(cacheDir).apply { mkdirs() }
                            // Mantém só o comprovante atual na pasta de cache.
                            dir.listFiles()?.forEach { it.delete() }
                            java.io.File(dir,name).writeBytes(bytes)
                            val uri=Uri.parse("content://$packageName.comprovantes/$name")
                            val send=Intent(Intent.ACTION_SEND).apply {
                                type="application/pdf"
                                putExtra(Intent.EXTRA_STREAM,uri)
                                putExtra(Intent.EXTRA_SUBJECT,"Comprovante Zypay")
                                clipData=android.content.ClipData.newRawUri(name,uri)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            runOnUiThread {
                                try { startActivity(Intent.createChooser(send,"Compartilhar comprovante")); reply(id,true) }
                                catch(_:Exception){ reply(id,false) }
                            }
                        } catch(_:Exception){ reply(id,false) }
                    }
                }
                "chunk","finish","cancel" -> io.execute {
                    if(token.isEmpty() || data.substringBefore(':')!=token) return@execute reply(id,false)
                    try {
                        if(op=="chunk"){
                            val bytes=Base64.decode(data.substringAfter(':'),Base64.NO_WRAP)
                            check(bytes.size in 1..32768 && bytes.size<=remaining)
                            if(remaining==expected) check(Policy.backupHeader(bytes))
                            output!!.write(bytes)
                            remaining-=bytes.size
                        } else {
                            check(op=="cancel" || remaining==0L)
                            output!!.close()
                            output=null
                            token=""
                        }
                        reply(id,true)
                    } catch(_:Exception){closeSave();reply(id,false)}
                }
                "scan","write" -> {
                    check(adapter?.isEnabled==true && tagJob==null)
                    if(op=="write") check(Policy.nfcPayload(data))
                    tagJob=id to data
                    adapter!!.enableReaderMode(this, { tag -> receivedTag(tag) },
                        NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V,null)
                    if(op=="scan") reply(id,true)
                }
                "notify" -> {
                    val args=JSONObject(data)
                    val alert=requireNotNull(Policy.alert(args.getString("title"),args.optString("text"),args.optString("tag")))
                    val now=SystemClock.elapsedRealtime()
                    alertTimes.removeAll { now-it>=60_000 }
                    check(Policy.alertAllowed(alertTimes,now))
                    alertTimes.add(now)
                    reply(id,Alerts.show(this,alert))
                }
                "cancelNfc" -> {stopNfc();reply(id,true)}
                else -> reply(id,false)
            }
        } catch(_:Exception){
            if(saveId==id) saveId=null
            if(tagJob?.first==id) stopNfc()
            reply(id,false)
        }
    }
    // Cifra ou decifra com a chave do Keystore. Se a autenticação expirou, pede biometria e tenta uma vez mais.
    private fun keystore(id:String,op:String,args:JSONObject,retry:Boolean) {
        val aad=Base64.decode(args.optString("aad"),Base64.NO_WRAP)
        val value=Base64.decode(args.getString("value"),Base64.NO_WRAP)
        vault.execute {
            try {
                val out=if(op=="seal") guard.seal(value,aad) else guard.open(value,aad)
                try { reply(id,true,Base64.encodeToString(out,Base64.NO_WRAP)) } finally { if(op=="open") out.fill(0) }
            } catch(_:NotAuthenticated) {
                if(!retry) return@execute reply(id,false,"auth")
                runOnUiThread {
                    guard.authenticate(if(op=="seal") "Proteger a carteira" else "Usar a carteira") { ok ->
                        if(ok) keystore(id,op,args,false) else reply(id,false,"auth")
                    }
                }
            } catch(_:KeyInvalidated) {
                reply(id,false,"invalidated")
            } catch(_:Exception) {
                reply(id,false)
            } finally {
                if(op=="seal") value.fill(0)
            }
        }
    }
    // Com sessão aberta, um serviço em primeiro plano mantém o processo vivo fora da tela.
    private fun setSession(on:Boolean) {
        if(on==session) return
        session=on
        if(!on) { KeepAliveService.stop(this);autoInstall();return }
        KeepAliveService.exit={ runOnUiThread { if(!isDestroyed) finishAndRemoveTask() } }
        if(android.os.Build.VERSION.SDK_INT>=33 && !askedNotify &&
           checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) {
            askedNotify=true
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),NOTIFY)
        }
        KeepAliveService.start(this)
    }
    private fun closeSave(){runCatching{output?.close()};output=null;token=""}
    private fun stopNfc() {
        tagJob=null
        runCatching {adapter?.disableReaderMode(this)}
    }
    private fun receivedTag(tag:Tag) {
        val job=tagJob?:return
        val (id,text)=job
        val result=runCatching {
            val device=Ndef.get(tag)
            if(text.isNotEmpty()){
                val msg=NdefMessage(arrayOf(NdefRecord.createTextRecord("pt",text)))
                if(device!=null) device.use {
                    it.connect()
                    check(it.isWritable && it.maxSize>=msg.toByteArray().size &&
                        it.ndefMessage?.records.orEmpty().all { r->r.tnf==NdefRecord.TNF_EMPTY })
                    it.writeNdefMessage(msg)
                } else requireNotNull(NdefFormatable.get(tag)).use {it.connect();it.format(msg)}
                ""
            } else requireNotNull(device).use {
                it.connect()
                val p=it.ndefMessage.records.first{r->r.tnf==NdefRecord.TNF_WELL_KNOWN && r.type.contentEquals(NdefRecord.RTD_TEXT)}.payload
                check(p.size in 2..4096 && p[0].toInt()>=0)
                val start=1+(p[0].toInt() and 63)
                String(p,start,p.size-start,Charsets.UTF_8)
            }
        }
        runOnUiThread {
            if(tagJob!==job) return@runOnUiThread
            stopNfc()
            if(text.isEmpty()) tell(JSONObject().put("event","nfc").put("text",result.getOrNull()))
            else reply(id,result.isSuccess)
        }
    }
    override fun onRequestPermissionsResult(code:Int,permissions:Array<out String>,results:IntArray){
        super.onRequestPermissionsResult(code,permissions,results)
        if (code==CAMERA) camera?.let {
            camera=null
            if (results.firstOrNull()==PackageManager.PERMISSION_GRANTED && web.url==START) it.grant(it.resources)
            else it.deny()
        }
    }
    override fun onActivityResult(code:Int,result:Int,data:Intent?) {
        super.onActivityResult(code,result,data)
        if(guard.onActivityResult(code,result)) return
        if(!::web.isInitialized) return
        val uri=data?.data?.takeIf { result==RESULT_OK && it.scheme=="content" && web.url==START }
        if(code==PICK){picker?.onReceiveValue(uri?.let { arrayOf(it) });picker=null}
        if(code==SAVE){
            val id=saveId?:return
            saveId=null
            if(uri==null) return reply(id,false)
            token=UUID.randomUUID().toString()
            remaining=expected
            io.execute {
                try {
                    output=requireNotNull(contentResolver.openOutputStream(uri,"wt"))
                    reply(id,true,token)
                } catch(_:Exception){closeSave();reply(id,false)}
            }
        }
    }
    override fun onPause(){
        stopNfc()
        super.onPause()
    }
    override fun onResume() {
        super.onResume()
        lock()
        if(::web.isInitialized) checkUpdate()
        if(askedInstall) { askedInstall=false;showUpdate() }
    }
    override fun onStart() {
        super.onStart()
        background=false
        // Ao voltar do segundo plano: bloqueia após o prazo, ou pede de novo se ficou bloqueado.
        lockState.onStart(SystemClock.elapsedRealtime(),guard.prompting)
    }
    override fun onStop() {
        lockState.onStop(SystemClock.elapsedRealtime(),guard.prompting)
        background=true
        autoInstall()
        super.onStop()
    }
    @Deprecated("Android back navigation")
    override fun onBackPressed(){
        if(!::web.isInitialized || locked) return moveTaskToBack(true).let{}
        web.evaluateJavascript("""(()=>{const b=document.querySelector('dialog[open] [value="no"],#drawer [data-action="closeDrawer"],#screen .back');if(b){b.click();return true}return false})()"""){
            if(it!="true") moveTaskToBack(true)
        }
    }
    override fun onDestroy() {
        picker?.onReceiveValue(null)
        channel?.close();channel=null
        guard.cancel()
        if(session) KeepAliveService.stop(this)
        KeepAliveService.exit=null
        io.execute {closeSave()};io.shutdown()
        vault.shutdown()
        updater?.shutdown()
        SelfUpdate.listener=null
        if(::web.isInitialized) web.destroy()
        super.onDestroy()
    }
}
