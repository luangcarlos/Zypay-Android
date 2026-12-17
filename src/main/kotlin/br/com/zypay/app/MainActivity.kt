package br.com.zypay.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.os.Bundle
import android.util.Base64
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.*
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors

private const val ORIGIN="https://appassets.androidplatform.net"
private const val START="$ORIGIN/mobile.html"
private const val CAMERA=1
private const val PICK=2
private const val SAVE=3

class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var inventory: JSONObject
    private lateinit var release: String
    private var channel: WebMessagePort?=null
    private var camera: PermissionRequest?=null
    private var picker: ValueCallback<Array<Uri>>?=null
    private val io=Executors.newSingleThreadExecutor()
    private val adapter by lazy { NfcAdapter.getDefaultAdapter(this) }
    @Volatile private var tagJob: Pair<String,String>?=null
    private var saveId: String?=null
    private var expected=0L
    private var remaining=0L
    private var output: OutputStream?=null
    @Volatile private var token=""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (android.os.Build.VERSION.SDK_INT>=31) runCatching { window.setHideOverlayWindows(true) }
        WebView.setWebContentsDebuggingEnabled(false)
        val bundle=JSONObject(assets.open("zy-version.json").bufferedReader().use { it.readText() })
        inventory=bundle.getJSONObject("assets")
        release=bundle.getString("release")
        check(release.matches(Regex("[a-f0-9]{64}")) && inventory.getString("p2p/release.json")==release)
        web=WebView(this)
        web.filterTouchesWhenObscured=true
        web.setBackgroundColor(Color.rgb(247,246,252))
        if (android.os.Build.VERSION.SDK_INT>=35) {
            web.setOnApplyWindowInsetsListener { view,insets ->
                val v=insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                view.setPadding(v.left,v.top,v.right,v.bottom)
                insets
            }
        }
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
                r.url.toString()!=START || !r.isForMainFrame
            override fun shouldInterceptRequest(view:WebView,r:WebResourceRequest):WebResourceResponse? {
                val url=r.url
                if (url.scheme!="https") return denied()
                if (url.host!="appassets.androidplatform.net") return if(r.isForMainFrame) denied() else null
                val path=url.encodedPath?.removePrefix("/") ?: return denied()
                if(url.authority!="appassets.androidplatform.net" || url.query!=null || r.method!="GET" ||
                   (r.isForMainFrame && url.toString()!=START) || !inventory.has(path)) return denied()
                return runCatching {
                    val data=assets.open(path).use { it.readBytes() }
                    val hash=MessageDigest.getInstance("SHA-256").digest(data).joinToString(""){ "%02x".format(it) }
                    check(hash==inventory.getString(path))
                    val mime=when(path.substringAfterLast('.')) {
                        "js","mjs" -> "application/javascript"
                        "json","webmanifest" -> "application/json"
                        "png" -> "image/png"
                        "php","html" -> "text/html"
                        else -> "application/octet-stream"
                    }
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
                        if(raw.length<=46000) runCatching { handle(JSONObject(raw)) }
                    }
                })
                view.postWebMessage(WebMessage("zy-native",arrayOf(pair[1])),Uri.parse(ORIGIN))
            }
        }
        web.webChromeClient=object:WebChromeClient(){
            override fun onPermissionRequest(r:PermissionRequest) {
                if (r.origin.toString().trimEnd('/')!=ORIGIN || web.url!=START || camera!=null ||
                    !r.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))) return r.deny()
                if(checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) r.grant(r.resources)
                else { camera=r;requestPermissions(arrayOf(Manifest.permission.CAMERA),CAMERA) }
            }
            override fun onPermissionRequestCanceled(r:PermissionRequest) { if(camera===r) camera=null }
            override fun onShowFileChooser(view:WebView,callback:ValueCallback<Array<Uri>>,params:FileChooserParams):Boolean {
                if(view.url!=START || picker!=null) return false
                picker=callback
                return try {
                    startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        type="*/*";addCategory(Intent.CATEGORY_OPENABLE)
                    },PICK)
                    true
                } catch(_:Exception){picker=null;false}
            }
        }
        setContentView(web)
        web.loadUrl(START)
    }
    private fun denied()=WebResourceResponse("text/plain","UTF-8",403,"Forbidden",emptyMap(),ByteArrayInputStream(byteArrayOf()))
    private fun tell(message:JSONObject) {
        runOnUiThread { if (!isDestroyed && web.url==START) channel?.postMessage(WebMessage(message.toString())) }
    }
    private fun reply(id:String,ok:Boolean,value:Any=true) =
        tell(JSONObject().put("id",id).put("ok",ok).put("value",value))
    private fun handle(msg:JSONObject) {
        val id=msg.getString("id")
        if (id.length!=36 || runCatching { UUID.fromString(id).toString() }.getOrNull()!=id) return
        val data=msg.optString("data")
        try {
            when(val op=msg.getString("action")){
                "capabilities" -> reply(id,true,adapter!=null)
                "external" -> {
                    val repo="https://github.com/luangcarlos/Zypay"
                    val tag="teste-"+release.take(12)
                    val target=when(data) {
                        "$ORIGIN/API.md" -> "$repo/blob/$tag/API.md"
                        "$ORIGIN/downloads/Zypay.zip","$ORIGIN/downloads/Zypay-bootstrap.zip","$ORIGIN/downloads/Zypay-api.zip" ->
                            "$repo/releases/download/$tag/"+data.substringAfterLast('/')
                        repo,"$repo-Android",
                        "https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados",
                        "https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm" -> data
                        else -> error("URL")
                    }
                    val uri=Uri.parse(target)
                    startActivity(Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE))
                    reply(id,true)
                }
                "save" -> {
                    check(saveId==null && token.isEmpty() && data.toLong() in 64L..(65L*1024*1024))
                    expected=data.toLong()
                    saveId=id
                    startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        type="application/octet-stream";addCategory(Intent.CATEGORY_OPENABLE)
                        putExtra(Intent.EXTRA_TITLE,"Zypay-backup.zypay")
                    },SAVE)
                }
                "chunk","finish","cancel" -> io.execute {
                    if(token.isEmpty() || data.substringBefore(':')!=token) return@execute reply(id,false)
                    try {
                        if(op=="chunk"){
                            val bytes=Base64.decode(data.substringAfter(':'),Base64.NO_WRAP)
                            check(bytes.size in 1..32768 && bytes.size<=remaining)
                            if(remaining==expected) check(String(bytes,0,15,Charsets.UTF_8)=="ZYPAY-BACKUP-2\n")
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
                    if(op=="write") check(data.length in 10..2048 && (data.startsWith("ZYPAY1") || data.startsWith("ZYPAY2")))
                    tagJob=id to data
                    adapter!!.enableReaderMode(this, { tag -> receivedTag(tag) },
                        NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V,null)
                    if(op=="scan") reply(id,true)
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
    @Deprecated("Android back navigation")
    override fun onBackPressed(){
        web.evaluateJavascript("""(()=>{const b=document.querySelector('dialog[open] [value="no"],#drawer [data-action="closeDrawer"],#screen .back');if(b){b.click();return true}return false})()"""){
            if(it!="true") moveTaskToBack(true)
        }
    }
    override fun onDestroy() {
        picker?.onReceiveValue(null)
        channel?.close();channel=null
        io.execute {closeSave()};io.shutdown()
        web.destroy()
        super.onDestroy()
    }
}
