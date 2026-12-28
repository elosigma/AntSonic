package pl.myatmos.remote

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Localhost HTTP Range 206 caching proxy inside the Android APK.
 * Lists .myatmos movies from the user's shared Google Drive folder and streams
 * video.mp4 + 4x 5.1.2 audio stems in 2 MB temporary cache blocks (auto-deleted on exit/finish).
 */
class GDriveStreamProxy(private val cacheRoot: File) {
    companion object {
        const val DEFAULT_FOLDER_ID = "1rTSjHV3Oh_El_mISX2SWUUafelHSO0wl"
        const val BLOCK_SIZE = 2 * 1024 * 1024 // 2 MB cache blocks
        const val UA = "Mozilla/5.0 (Linux; Android 13) MyAtmos/2.0"
    }

    data class ZipSpan(val dataOffset: Long, val size: Long)
    data class RemotePackage(
        val fileId: String,
        val totalSize: Long,
        val entries: Map<String, ZipSpan>,
        val manifestJson: String
    )

    private var serverSocket: ServerSocket? = null
    private val pool = Executors.newCachedThreadPool()
    private val packages = ConcurrentHashMap<String, RemotePackage>()
    private val blockLocks = ConcurrentHashMap<String, Any>()
    @Volatile private var running = false
    @Volatile private var activeFileId: String? = null

    val port: Int
        get() = serverSocket?.localPort ?: 0

    fun start() {
        clearAllCache()
        val ss = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        running = true
        pool.execute {
            while (running) {
                try {
                    val client = ss.accept()
                    pool.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        }
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) {}
        pool.shutdownNow()
        clearAllCache()
    }

    fun clearAllCache() {
        try {
            if (cacheRoot.exists()) {
                cacheRoot.deleteRecursively()
            }
            cacheRoot.mkdirs()
        } catch (_: Exception) {}
    }

    private fun clearOtherCaches(keepFileId: String) {
        try {
            cacheRoot.listFiles()?.forEach { f ->
                if (f.name != keepFileId) f.deleteRecursively()
            }
        } catch (_: Exception) {}
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            s.soTimeout = 30000
            val reader = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.UTF_8))
            val out = s.getOutputStream()
            val reqLine = reader.readLine() ?: return
            val parts = reqLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val rawTarget = parts[1]

            var rangeHeader: String? = null
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val k = line.substring(0, colon).trim().lowercase()
                    val v = line.substring(colon + 1).trim()
                    if (k == "range") rangeHeader = v
                }
            }

            if (method == "OPTIONS") {
                writeHeaders(out, 204, "No Content", "text/plain", 0, null)
                return
            }

            val qIdx = rawTarget.indexOf('?')
            val path = URLDecoder.decode(if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget, "UTF-8")
            val query = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""

            try {
                when {
                    path == "/gdrive/list" -> handleList(out, query)
                    path.startsWith("/gdrive/open/") -> {
                        val fid = path.removePrefix("/gdrive/open/").trim('/')
                        handleOpen(out, fid)
                    }
                    path.startsWith("/gdrive/media/") -> {
                        val rest = path.removePrefix("/gdrive/media/").trim('/')
                        val slash = rest.indexOf('/')
                        if (slash <= 0) {
                            writeJson(out, 400, """{"ok":false,"error":"Bad media path"}""")
                        } else {
                            val fid = rest.substring(0, slash)
                            val member = rest.substring(slash + 1)
                            handleMedia(out, fid, member, rangeHeader)
                        }
                    }
                    path == "/gdrive/clear" -> {
                        clearAllCache()
                        activeFileId = null
                        writeJson(out, 200, """{"ok":true}""")
                    }
                    else -> writeJson(out, 404, """{"ok":false,"error":"Not found"}""")
                }
            } catch (e: Exception) {
                val msg = JSONObject.quote(e.message ?: e.toString())
                try { writeJson(out, 502, """{"ok":false,"error":$msg}""") } catch (_: Exception) {}
            }
        }
    }

    private fun extractFolderId(query: String): String {
        val params = query.split("&").associate {
            val eq = it.indexOf('=')
            if (eq > 0) it.substring(0, eq) to URLDecoder.decode(it.substring(eq + 1), "UTF-8") else it to ""
        }
        val raw = (params["folder"] ?: "").trim()
        if (raw.isEmpty()) return DEFAULT_FOLDER_ID
        val m = Regex("folders/([A-Za-z0-9_-]+)").find(raw)
        return m?.groupValues?.get(1) ?: raw
    }

    private fun fetchEmbeddedFolderEntries(folderId: String): List<Pair<String, String>> {
        val url = "https://drive.google.com/embeddedfolderview?id=$folderId#list"
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 12000
            readTimeout = 15000
            setRequestProperty("User-Agent", UA)
        }
        val html = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        val regex = Regex("""id="entry-([^"]+)"[^>]*>.*?<div class="flip-entry-title">([^<]+)</div>""", setOf(RegexOption.DOT_MATCHES_ALL))
        return regex.findAll(html).map { it.groupValues[1] to it.groupValues[2].trim() }.toList()
    }

    private fun handleList(out: OutputStream, query: String) {
        val rootId = extractFolderId(query)
        var entries = fetchEmbeddedFolderEntries(rootId)
        val filmySub = entries.firstOrNull { it.second.equals("Filmy", ignoreCase = true) }
        if (filmySub != null) {
            val subEntries = fetchEmbeddedFolderEntries(filmySub.first)
            if (subEntries.isNotEmpty()) {
                entries = subEntries + entries.filter { !it.second.equals("Filmy", ignoreCase = true) }
            }
        }
        val mediaExts = listOf(".myatmos", ".mp4", ".mkv", ".m4a", ".mp3", ".wav", ".flac")
        val arr = JSONArray()
        for ((id, name) in entries) {
            val lower = name.lowercase()
            if (mediaExts.none { lower.endsWith(it) }) continue
            val isMyAtmos = lower.endsWith(".myatmos")
            val obj = JSONObject()
            obj.put("id", id)
            obj.put("filename", name)
            obj.put("title", name.substringBeforeLast('.'))
            obj.put("isMyAtmos", isMyAtmos)
            obj.put("downloadUrl", downloadUrl(id))
            arr.put(obj)
        }
        val root = JSONObject()
        root.put("ok", true)
        root.put("folderId", rootId)
        root.put("movies", arr)
        writeJson(out, 200, root.toString())
    }

    private fun downloadUrl(fileId: String): String =
        "https://drive.usercontent.google.com/download?id=$fileId&export=download&confirm=t"

    private fun fetchRange(fileId: String, start: Long, end: Long): Pair<ByteArray, Long> {
        val conn = (URL(downloadUrl(fileId)).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = true
            connectTimeout = 15000
            readTimeout = 25000
            setRequestProperty("User-Agent", UA)
            setRequestProperty("Range", "bytes=$start-$end")
        }
        val code = conn.responseCode
        if (code != 206 && code != 200) {
            throw RuntimeException("Google Drive HTTP $code")
        }
        val cr = conn.getHeaderField("Content-Range") ?: ""
        val total = cr.substringAfter('/', "").toLongOrNull()
            ?: conn.contentLengthLong.takeIf { it > 0 }
            ?: 0L
        val buf = ByteArrayOutputStream()
        BufferedInputStream(conn.inputStream).use { ins ->
            val tmp = ByteArray(32768)
            while (true) {
                val n = ins.read(tmp)
                if (n <= 0) break
                buf.write(tmp, 0, n)
            }
        }
        return buf.toByteArray() to total
    }

    private fun ensurePackageIndexed(fileId: String): RemotePackage {
        packages[fileId]?.let { return it }

        // 1. Probe total size with tiny 64-byte Range request
        val (_, totalSize) = fetchRange(fileId, 0, 63)
        if (totalSize < 64) throw RuntimeException("Nieprawidłowy rozmiar pliku .myatmos na Dysku Google.")

        // 2. Fetch last 64 KB to parse ZIP EOCD + Central Directory
        val tailLen = minOf(65536L, totalSize)
        val tailStart = totalSize - tailLen
        val (tail, _) = fetchRange(fileId, tailStart, totalSize - 1)
        val tailBuf = ByteBuffer.wrap(tail).order(ByteOrder.LITTLE_ENDIAN)

        var eocdPos = -1
        for (i in tail.size - 22 downTo 0) {
            if (tailBuf.getInt(i) == 0x06054b50) {
                eocdPos = i
                break
            }
        }
        if (eocdPos < 0) throw RuntimeException("Brak nagłówka ZIP (.myatmos) w pliku na Dysku Google.")

        val cdEntries = tailBuf.getShort(eocdPos + 10).toInt() and 0xFFFF
        val cdSize = tailBuf.getInt(eocdPos + 12).toLong() and 0xFFFFFFFFL
        val cdOffset = tailBuf.getInt(eocdPos + 16).toLong() and 0xFFFFFFFFL

        val cdBytes = if (cdOffset >= tailStart) {
            val rel = (cdOffset - tailStart).toInt()
            tail.copyOfRange(rel, minOf(tail.size, rel + cdSize.toInt()))
        } else {
            fetchRange(fileId, cdOffset, cdOffset + cdSize - 1).first
        }
        val cdBuf = ByteBuffer.wrap(cdBytes).order(ByteOrder.LITTLE_ENDIAN)

        val entries = LinkedHashMap<String, ZipSpan>()
        var p = 0
        for (i in 0 until cdEntries) {
            if (p + 46 > cdBytes.size || cdBuf.getInt(p) != 0x02014b50) break
            val compSize = cdBuf.getInt(p + 20).toLong() and 0xFFFFFFFFL
            val nameLen = cdBuf.getShort(p + 28).toInt() and 0xFFFF
            val extraLen = cdBuf.getShort(p + 30).toInt() and 0xFFFF
            val commentLen = cdBuf.getShort(p + 32).toInt() and 0xFFFF
            val localHdrOffset = cdBuf.getInt(p + 42).toLong() and 0xFFFFFFFFL
            val name = String(cdBytes, p + 46, nameLen, Charsets.UTF_8)

            // Read 30-byte local header to find exact data start
            val (lh, _) = fetchRange(fileId, localHdrOffset, localHdrOffset + 29)
            val lhBuf = ByteBuffer.wrap(lh).order(ByteOrder.LITTLE_ENDIAN)
            val lhNameLen = lhBuf.getShort(26).toInt() and 0xFFFF
            val lhExtraLen = lhBuf.getShort(28).toInt() and 0xFFFF
            val dataOffset = localHdrOffset + 30L + lhNameLen + lhExtraLen
            entries[name] = ZipSpan(dataOffset, compSize)

            p += 46 + nameLen + extraLen + commentLen
        }

        val mSpan = entries["manifest.json"] ?: throw RuntimeException("Brak manifest.json w paczce.")
        val (mBytes, _) = fetchRange(fileId, mSpan.dataOffset, mSpan.dataOffset + mSpan.size - 1)
        val manifestStr = String(mBytes, Charsets.UTF_8)

        val pkg = RemotePackage(fileId, totalSize, entries, manifestStr)
        packages[fileId] = pkg
        return pkg
    }

    private fun handleOpen(out: OutputStream, fileId: String) {
        if (activeFileId != null && activeFileId != fileId) {
            clearOtherCaches(fileId)
        }
        activeFileId = fileId
        val pkg = ensurePackageIndexed(fileId)
        val res = JSONObject()
        res.put("ok", true)
        res.put("fileId", fileId)
        res.put("totalSizeMB", Math.round(pkg.totalSize / (1024.0 * 1024.0) * 100.0) / 100.0)
        res.put("manifest", JSONObject(pkg.manifestJson))
        writeJson(out, 200, res.toString())
    }

    private fun getCachedBlock(fileId: String, pkg: RemotePackage, member: String, span: ZipSpan, blockIdx: Long): File {
        val dir = File(cacheRoot, fileId)
        dir.mkdirs()
        val safeMember = member.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val blkFile = File(dir, "${safeMember}_b${blockIdx}.bin")
        val lockKey = "$fileId/$safeMember/$blockIdx"
        val lock = blockLocks.computeIfAbsent(lockKey) { Any() }
        synchronized(lock) {
            val relStart = blockIdx * BLOCK_SIZE
            val expectedLen = minOf(BLOCK_SIZE.toLong(), span.size - relStart)
            if (blkFile.isFile && blkFile.length() == expectedLen) {
                return blkFile
            }
            val absStart = span.dataOffset + relStart
            val absEnd = absStart + expectedLen - 1
            val (data, _) = fetchRange(fileId, absStart, absEnd)
            val tmp = File(dir, "${safeMember}_b${blockIdx}.tmp")
            tmp.writeBytes(data)
            tmp.renameTo(blkFile)
            return blkFile
        }
    }

    private fun handleMedia(out: OutputStream, fileId: String, member: String, rangeHeader: String?) {
        val pkg = ensurePackageIndexed(fileId)
        val span = pkg.entries[member] ?: run {
            writeJson(out, 404, """{"ok":false,"error":"Member not found"}""")
            return
        }
        val total = span.size
        var start = 0L
        var end = total - 1
        var status = 200

        if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
            val spec = rangeHeader.substringAfter("bytes=").substringBefore(",").trim()
            val dash = spec.indexOf('-')
            if (dash >= 0) {
                val sStr = spec.substring(0, dash).trim()
                val eStr = spec.substring(dash + 1).trim()
                if (sStr.isNotEmpty()) {
                    start = sStr.toLongOrNull() ?: 0L
                    end = if (eStr.isNotEmpty()) (eStr.toLongOrNull() ?: (total - 1)) else (total - 1)
                } else if (eStr.isNotEmpty()) {
                    val suffix = eStr.toLongOrNull() ?: 0L
                    start = maxOf(0L, total - suffix)
                    end = total - 1
                }
                end = minOf(end, total - 1)
                status = 206
            }
        }

        val ctype = when {
            member.endsWith(".mp4") -> "video/mp4"
            member.endsWith(".m4a") -> "audio/mp4"
            member.endsWith(".json") -> "application/json; charset=utf-8"
            else -> "application/octet-stream"
        }
        val contentLen = end - start + 1
        val cr = if (status == 206) "bytes $start-$end/$total" else null
        writeHeaders(out, status, if (status == 206) "Partial Content" else "OK", ctype, contentLen, cr)

        var cursor = start
        while (cursor <= end) {
            val blkIdx = cursor / BLOCK_SIZE
            val blkOffset = (cursor % BLOCK_SIZE).toInt()
            val blkFile = getCachedBlock(fileId, pkg, member, span, blkIdx)
            val toRead = minOf(end - cursor + 1, blkFile.length() - blkOffset).toInt()
            blkFile.inputStream().use { fis ->
                if (blkOffset > 0) fis.skip(blkOffset.toLong())
                var rem = toRead
                val buf = ByteArray(32768)
                while (rem > 0) {
                    val n = fis.read(buf, 0, minOf(buf.size, rem))
                    if (n <= 0) break
                    out.write(buf, 0, n)
                    rem -= n
                }
            }
            out.flush()
            cursor += toRead
        }
    }

    private fun writeHeaders(
        out: OutputStream,
        status: Int,
        reason: String,
        ctype: String,
        contentLength: Long,
        contentRange: String?
    ) {
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
        sb.append("Content-Type: ").append(ctype).append("\r\n")
        sb.append("Content-Length: ").append(contentLength).append("\r\n")
        sb.append("Accept-Ranges: bytes\r\n")
        if (contentRange != null) {
            sb.append("Content-Range: ").append(contentRange).append("\r\n")
        }
        sb.append("Access-Control-Allow-Origin: *\r\n")
        sb.append("Access-Control-Allow-Headers: Range\r\n")
        sb.append("Cache-Control: no-cache\r\n")
        sb.append("Connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.UTF_8))
        out.flush()
    }

    private fun writeJson(out: OutputStream, status: Int, json: String) {
        val bytes = json.toByteArray(Charsets.UTF_8)
        writeHeaders(out, status, if (status == 200) "OK" else "Error", "application/json; charset=utf-8", bytes.size.toLong(), null)
        out.write(bytes)
        out.flush()
    }
}
