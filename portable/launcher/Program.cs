using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Program
{
    private static int Port = 30141;
    private const string Host = "127.0.0.1";
    private static readonly string Root = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
    private static readonly string AppRoot = Path.Combine(Root, "app");
    private static readonly string RuntimeRoot = Path.Combine(Root, "runtime");
    private static readonly string DataRoot = Path.Combine(Root, "data");
    private static readonly string LogsRoot = Path.Combine(Root, "logs");
    private static readonly string ManifestPath = Path.Combine(Root, "portable-manifest.json");
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static bool NonInteractive;
    private static NetworkRoute PreferredRoute;
    private static readonly int[] CommonLocalProxyPorts = { 10808, 10809, 7897, 7890, 18110, 2080, 20171, 1080 };
    private static readonly string[] ManagedEntries =
    {
        "app",
        "runtime",
        "Pi-Web-Portable.exe",
        "portable-manifest.json",
        "README.txt",
        "pi-agent-icon.ico",
    };

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            NonInteractive = HasArg(args, "--non-interactive");
            var portArgument = GetArg(args, "--port");
            if (portArgument != null && (!int.TryParse(portArgument, out Port) || Port < 1 || Port > 65535))
                throw new ArgumentException("Invalid --port.");
            ConfigureNetworkDefaults();

            if (HasArg(args, "--self-test")) return SelfTest();
            if (HasArg(args, "--stop")) return StopManagedServer();
            if (HasArg(args, "--apply-update")) return ApplyUpdate(args);
            if (HasArg(args, "--verify-update")) return VerifyLatestRelease(LoadManifest());
            if (HasArg(args, "--apply-local-update"))
            {
                var archive = GetArg(args, "--archive");
                var checksum = GetArg(args, "--checksum");
                if (string.IsNullOrEmpty(archive) || string.IsNullOrEmpty(checksum))
                    throw new ArgumentException("--apply-local-update requires --archive and --checksum.");
                VerifyChecksum(archive, checksum);
                StartUpdater(archive, HasArg(args, "--relaunch"), true);
                return 0;
            }

            var manifest = LoadManifest();
            if (HasArg(args, "--check-update"))
            {
                return TryOfferUpdate(manifest, true);
            }
            if (!HasArg(args, "--no-update") && manifest.AutoUpdate)
            {
                TryOfferUpdate(manifest, false);
            }

            return RunServer(!HasArg(args, "--no-open"));
        }
        catch (Exception error)
        {
            Log("Fatal launcher error: " + error);
            ShowError("Pi Web 启动失败，请查看 logs\\launcher.log。");
            return 1;
        }
    }

    private static int SelfTest()
    {
        var missing = GetMissingPackageFiles(Root);

        if (missing.Count > 0)
        {
            Log("Self-test failed. Missing: " + string.Join("; ", missing));
            return 2;
        }

        try
        {
            EnsureCompatibleRuntime(Root);
            SelfTestArchiveExtraction();
            SelfTestDownloadResume();
        }
        catch (Exception error)
        {
            Log("Self-test failed. Archive extraction: " + error);
            return 3;
        }

        Log("Self-test passed. Portable version: " + LoadManifest().PortableVersion);
        return 0;
    }

    private static void SelfTestArchiveExtraction()
    {
        var longEntry = "app/" + new string('a', 71) + "/" + new string('b', 70) + "/" + new string('c', 56) + ".txt";
        var testRoot = CreateShortScratchDirectory(longEntry.Length + 5);
        var archive = Path.Combine(testRoot, "self-test.zip");
        var extraction = Path.Combine(testRoot, "out");
        try
        {
            Directory.CreateDirectory(extraction);
            using (var file = File.Create(archive))
            using (var zip = new ZipArchive(file, ZipArchiveMode.Create))
            using (var writer = new StreamWriter(zip.CreateEntry(longEntry).Open()))
            {
                writer.Write("ok");
            }

            ExtractSafely(archive, extraction);
            var extractedFile = Path.Combine(extraction, longEntry.Replace('/', Path.DirectorySeparatorChar));
            if (File.ReadAllText(extractedFile) != "ok")
                throw new InvalidDataException("Long-path archive entry was not extracted correctly.");

            var unsafeArchive = Path.Combine(testRoot, "unsafe.zip");
            using (var file = File.Create(unsafeArchive))
            using (var zip = new ZipArchive(file, ZipArchiveMode.Create))
            using (var writer = new StreamWriter(zip.CreateEntry("../escaped.txt").Open()))
            {
                writer.Write("no");
            }

            var rejected = false;
            try { ExtractSafely(unsafeArchive, Path.Combine(testRoot, "bad")); }
            catch (InvalidDataException) { rejected = true; }
            if (!rejected || File.Exists(Path.Combine(testRoot, "escaped.txt")))
                throw new InvalidDataException("Unsafe archive path was not rejected.");

            var installed = Path.Combine(testRoot, "installed");
            var update = Path.Combine(testRoot, "update");
            Directory.CreateDirectory(Path.Combine(installed, "app"));
            Directory.CreateDirectory(Path.Combine(update, "app"));
            File.WriteAllText(Path.Combine(installed, "app", "marker.txt"), "old");
            File.WriteAllText(Path.Combine(update, "app", "marker.txt"), "new");
            ReplacePackage(update, installed);
            if (File.ReadAllText(Path.Combine(installed, "app", "marker.txt")) != "new")
                throw new InvalidDataException("Package replacement self-test failed.");

            // Simulate an old launcher still holding its executable open when
            // the updater reaches it, after app/runtime have moved to backup.
            var lockedExe = Path.Combine(installed, "Pi-Web-Portable.exe");
            File.WriteAllText(lockedExe, "old-launcher");
            File.WriteAllText(Path.Combine(installed, "README.txt"), "old-readme");
            File.WriteAllText(Path.Combine(installed, "app", "marker.txt"), "old");
            File.WriteAllText(Path.Combine(update, "Pi-Web-Portable.exe"), "new-launcher");
            var refused = false;
            using (var locked = new FileStream(lockedExe, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                try { ReplacePackage(update, installed); }
                catch (IOException) { refused = true; }
                if (File.ReadAllText(Path.Combine(installed, "app", "marker.txt")) != "old"
                    || File.ReadAllText(Path.Combine(installed, "README.txt")) != "old-readme")
                    throw new InvalidDataException("Partial backup failure damaged the original package.");
            }
            if (!refused || File.ReadAllText(lockedExe) != "old-launcher")
                throw new InvalidDataException("Locked-launcher rollback self-test failed.");

            refused = false;
            try { ReplacePackage(update, installed, delegate { throw new InvalidDataException("Simulated validation failure"); }); }
            catch (InvalidDataException) { refused = true; }
            if (!refused || File.ReadAllText(Path.Combine(installed, "app", "marker.txt")) != "old"
                || File.ReadAllText(lockedExe) != "old-launcher")
                throw new InvalidDataException("Post-install validation rollback self-test failed.");
        }
        finally { TryDeleteDirectory(testRoot); }
    }

    private static List<string> GetMissingPackageFiles(string root)
    {
        var missing = new List<string>();
        var required = new[]
        {
            Path.Combine(root, "runtime", "node.exe"),
            Path.Combine(root, "app", "bin", "pi-web.js"),
            Path.Combine(root, "app", "package.json"),
            Path.Combine(root, "app", "node_modules", "next", "package.json"),
            Path.Combine(root, "app", ".next", "BUILD_ID"),
            Path.Combine(root, "portable-manifest.json"),
            Path.Combine(root, "Pi-Web-Portable.exe"),
        };
        foreach (var path in required) if (!File.Exists(path)) missing.Add(path);
        return missing;
    }

    private static void EnsureCompletePackage(string root)
    {
        var missing = GetMissingPackageFiles(root);
        if (missing.Count > 0) throw new InvalidDataException("Portable package is incomplete: " + string.Join("; ", missing));
    }

    private static void EnsureCompatibleRuntime(string root)
    {
        var package = Json.DeserializeObject(File.ReadAllText(Path.Combine(root, "app", "package.json"))) as Dictionary<string, object>;
        var engines = package != null && package.ContainsKey("engines") ? package["engines"] as Dictionary<string, object> : null;
        var range = engines != null ? GetString(engines, "node", "") : "";
        var match = Regex.Match(range, @"^\s*>=\s*(\d+\.\d+\.\d+)\s*$");
        if (!match.Success) throw new InvalidDataException("Unsupported Node.js engine range: " + range);
        using (var process = Process.Start(new ProcessStartInfo
        {
            FileName = Path.Combine(root, "runtime", "node.exe"),
            Arguments = "--version",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
        }))
        {
            if (process == null || !process.WaitForExit(10000)) throw new IOException("Bundled Node.js version check timed out.");
            var actual = process.StandardOutput.ReadToEnd().Trim();
            if (process.ExitCode != 0 || CompareVersions(actual, match.Groups[1].Value) < 0)
                throw new InvalidDataException("Bundled Node.js " + actual + " does not satisfy " + range);
        }
    }

    private static int RunServer(bool openBrowser)
    {
        var url = "http://" + Host + ":" + Port + "/";
        if (IsHealthy())
        {
            if (openBrowser) OpenBrowser(url);
            return 0;
        }
        if (IsPortListening())
        {
            Log("An existing server is listening but is slow; no duplicate process was started.");
            if (openBrowser) OpenBrowser(url);
            return 0;
        }

        var node = Path.Combine(RuntimeRoot, "node.exe");
        var cli = Path.Combine(AppRoot, "bin", "pi-web.js");
        var build = Path.Combine(AppRoot, ".next", "BUILD_ID");
        if (!File.Exists(node) || !File.Exists(cli) || !File.Exists(build))
        {
            Log("Production package is incomplete.");
            ShowError("便携包文件不完整，请重新下载或重新打包。");
            return 2;
        }

        Directory.CreateDirectory(DataRoot);
        Directory.CreateDirectory(LogsRoot);
        var stdoutPath = Path.Combine(LogsRoot, "pi-web.stdout.log");
        var stderrPath = Path.Combine(LogsRoot, "pi-web.stderr.log");
        var pidPath = Path.Combine(DataRoot, "pi-web.pid");

        var info = new ProcessStartInfo
        {
            FileName = node,
            Arguments = Quote(cli) + " --port " + Port + " --hostname " + Host + " --no-open",
            WorkingDirectory = AppRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        ConfigurePlugins(info);

        var child = Process.Start(info);
        if (child == null) throw new InvalidOperationException("Could not start the bundled Node.js process.");
        File.WriteAllText(pidPath, child.Id.ToString());
        Log("Started Pi Web process " + child.Id + ".");

        var outputTask = PumpAsync(child.StandardOutput, stdoutPath);
        var errorTask = PumpAsync(child.StandardError, stderrPath);
        var ready = WaitForHealth(child, url, 180);
        if (!ready)
        {
            Log("Pi Web did not become ready within 180 seconds.");
            TryKill(child);
            ShowError("Pi Web 在 180 秒内未能启动，请查看 logs\\pi-web.stderr.log。");
            return 3;
        }

        if (openBrowser) OpenBrowser(url);
        child.WaitForExit();
        Task.WaitAll(new[] { outputTask, errorTask }, 5000);
        TryDelete(pidPath);
        Log("Pi Web process exited with code " + child.ExitCode + ".");
        return child.ExitCode;
    }

    // Optional browser plugins (app\plugins, e.g. long-press voice input) are loaded by
    // preloading the plugin loader into the Pi Web server process. Missing plugins are not an error.
    private static void ConfigurePlugins(ProcessStartInfo info)
    {
        var loader = Path.Combine(AppRoot, "plugins", "piweb-plugin-loader.cjs");
        if (!File.Exists(loader)) return;
        var existing = info.EnvironmentVariables["NODE_OPTIONS"] ?? "";
        if (existing.IndexOf("piweb-plugin-loader", StringComparison.OrdinalIgnoreCase) < 0)
        {
            // Node treats backslashes in NODE_OPTIONS as escapes, so pass a forward-slash path.
            var option = "--require \"" + loader.Replace('\\', '/') + "\"";
            info.EnvironmentVariables["NODE_OPTIONS"] = (existing + " " + option).Trim();
        }
        info.EnvironmentVariables["PIWEB_PLUGIN_LOG_DIR"] = LogsRoot;
        Log("Browser plugins enabled: " + loader);
    }

    private static bool WaitForHealth(Process child, string url, int seconds)
    {
        var deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            if (child.HasExited) return false;
            if (IsHealthy()) return true;
            Thread.Sleep(500);
        }
        return false;
    }

    private static bool IsHealthy()
    {
        return IsHealthy("http://" + Host + ":" + Port + "/api/agent/running");
    }

    private static bool IsHealthy(string url)
    {
        try
        {
            using (var client = NewLoopbackHttpClient(5000))
            using (var response = client.GetAsync(url).Result)
            {
                return response.IsSuccessStatusCode
                    && response.Content.ReadAsStringAsync().Result.Contains("\"runningSessionIds\"");
            }
        }
        catch
        {
            return false;
        }
    }

    private static bool IsPortListening()
    {
        try
        {
            using (var client = new TcpClient())
                return client.ConnectAsync(Host, Port).Wait(1000) && client.Connected;
        }
        catch { return false; }
    }

    private static int TryOfferUpdate(Manifest manifest, bool force)
    {
        if (!force && !ShouldCheckForUpdate(manifest.UpdateCheckHours)) return 0;

        string archive = null;
        var notifyOnFailure = force;
        try
        {
            var release = GetLatestRelease(manifest);
            MarkUpdateCheck();
            if (release == null)
            {
                if (force) ShowInfo("没有找到可用的便携版 Release。");
                return 0;
            }
            if (CompareVersions(release.Version, manifest.PortableVersion) <= 0)
            {
                if (force) ShowInfo("当前已经是最新便携版：" + manifest.PortableVersion);
                return 0;
            }
            if (HasRunningSessions())
            {
                Log("Update " + release.Version + " deferred while agent sessions are running.");
                if (force) ShowInfo("有对话正在运行。请完成或停止任务后再次检查更新。");
                return 0;
            }

            var answer = NonInteractive ? DialogResult.No : MessageBox.Show(
                "发现 Pi Web 便携版 " + release.Version + "。\n\n是否立即下载并更新？",
                "Pi Web 便携版更新",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Information);
            if (answer != DialogResult.Yes) return 0;
            notifyOnFailure = true;

            archive = DownloadVerifiedArchive(release);

            StartUpdater(archive, true, false);
            archive = null;
            Environment.Exit(0);
        }
        catch (Exception error)
        {
            Log("Update check failed: " + error);
            if (notifyOnFailure) ShowError("自动更新失败，Pi Web 将继续使用当前版本。详情请查看 logs\\launcher.log。");
            return 1;
        }
        finally { TryDelete(archive); }
        return 0;
    }

    private static void StartUpdater(string archive, bool relaunch, bool preserveArchive)
    {
        var updater = Path.Combine(Path.GetTempPath(), "PiWebPortableUpdater-" + Guid.NewGuid().ToString("N") + ".exe");
        File.Copy(Process.GetCurrentProcess().MainModule.FileName, updater, true);
        Process.Start(new ProcessStartInfo
        {
            FileName = updater,
            Arguments = "--apply-update --parent-pid " + Process.GetCurrentProcess().Id
                + " --target " + Quote(Root) + " --archive " + Quote(Path.GetFullPath(archive))
                + (relaunch ? " --relaunch" : "") + (preserveArchive ? " --preserve-archive" : "")
                + " --port " + Port
                + (NonInteractive ? " --non-interactive" : ""),
            UseShellExecute = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        });
    }

    // The REST API allows 60 unauthenticated requests per hour per IP. Behind a shared
    // proxy or VPN exit that quota is often used up by others (403 rate limit exceeded),
    // so look up the latest release through github.com's redirect first, which does not
    // count against it, and only fall back to the API when that fails.
    private static ReleaseInfo GetLatestRelease(Manifest manifest)
    {
        if (string.IsNullOrEmpty(manifest.Repository)) return null;
        try
        {
            var release = GetLatestReleaseFromWeb(manifest);
            if (release != null) return release;
        }
        catch (Exception error)
        {
            Log("Release lookup via github.com failed, trying the API: " + DescribeError(error));
        }
        return GetLatestReleaseFromApi(manifest);
    }

    private static ReleaseInfo GetLatestReleaseFromWeb(Manifest manifest)
    {
        var baseUrl = "https://github.com/" + manifest.Repository + "/releases";
        var tag = ExecuteWithRoutes("lookup latest release", delegate(NetworkRoute route)
        {
            return FetchLatestTagNoRedirect(baseUrl + "/latest", route);
        });
        if (string.IsNullOrEmpty(tag) || !tag.StartsWith("portable-v", StringComparison.OrdinalIgnoreCase)) return null;

        var download = baseUrl + "/download/" + Uri.EscapeDataString(tag) + "/";
        var result = new ReleaseInfo
        {
            Version = ExtractVersion(tag),
            ArchiveUrl = download + Uri.EscapeDataString(manifest.AssetName),
            ChecksumUrl = download + Uri.EscapeDataString(manifest.AssetName + ".sha256"),
        };
        // A release whose assets are still uploading is not offered yet.
        if (!UrlExists(result.ChecksumUrl) || !UrlExists(result.ArchiveUrl)) return null;
        return result;
    }

    private static string FetchLatestTagNoRedirect(string latestUrl, NetworkRoute route)
    {
        var methods = new[] { HttpMethod.Head, HttpMethod.Get };
        Exception lastError = null;
        foreach (var method in methods)
        {
            try
            {
                using (var client = NewRouteHttpClient(route, 20000, false))
                using (var request = new HttpRequestMessage(method, latestUrl))
                using (var response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead).Result)
                {
                    var code = (int)response.StatusCode;
                    if (code == 404) return null;
                    if (method == HttpMethod.Head && (code == 405 || code == 501)) continue;
                    string target = null;
                    if (code >= 300 && code < 400 && response.Headers.Location != null)
                    {
                        target = response.Headers.Location.IsAbsoluteUri
                            ? response.Headers.Location.AbsolutePath
                            : response.Headers.Location.OriginalString;
                    }
                    else if (response.IsSuccessStatusCode && response.RequestMessage != null && response.RequestMessage.RequestUri != null)
                    {
                        target = response.RequestMessage.RequestUri.AbsolutePath;
                    }
                    else
                    {
                        throw new HttpRequestException("GitHub returned HTTP " + code + ".");
                    }
                    return ExtractReleaseTagFromPath(target);
                }
            }
            catch (Exception error)
            {
                lastError = error;
                if (method == HttpMethod.Head) continue;
                throw;
            }
        }
        if (lastError != null) throw lastError;
        return null;
    }

    private static string ExtractReleaseTagFromPath(string path)
    {
        if (string.IsNullOrEmpty(path)) return null;
        var clean = path;
        var queryIndex = clean.IndexOf('?');
        if (queryIndex >= 0) clean = clean.Substring(0, queryIndex);
        var hashIndex = clean.IndexOf('#');
        if (hashIndex >= 0) clean = clean.Substring(0, hashIndex);
        var marker = "/releases/tag/";
        var index = clean.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (index < 0) return null;
        var raw = clean.Substring(index + marker.Length).Trim('/');
        if (string.IsNullOrEmpty(raw)) return null;
        return Uri.UnescapeDataString(raw);
    }

    private static bool UrlExists(string url)
    {
        return ExecuteWithRoutes("check release asset", delegate(NetworkRoute route)
        {
            using (var client = NewRouteHttpClient(route, 20000, false))
            using (var request = new HttpRequestMessage(HttpMethod.Head, url))
            using (var response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead).Result)
            {
                var code = (int)response.StatusCode;
                if (code == 404) return false;
                if (code >= 200 && code < 400) return true;
                throw new HttpRequestException("GitHub returned HTTP " + code + " for asset check.");
            }
        });
    }

    private static ReleaseInfo GetLatestReleaseFromApi(Manifest manifest)
    {
        var endpoint = "https://api.github.com/repos/" + manifest.Repository + "/releases?per_page=100";
        return ExecuteWithRoutes("lookup release via API", delegate(NetworkRoute route)
        {
            using (var client = NewRouteHttpClient(route, 25000, true))
            using (var request = new HttpRequestMessage(HttpMethod.Get, endpoint))
            {
                var token = Environment.GetEnvironmentVariable("GITHUB_TOKEN");
                if (string.IsNullOrEmpty(token)) token = Environment.GetEnvironmentVariable("GH_TOKEN");
                if (!string.IsNullOrEmpty(token)) request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + token);
                using (var response = client.SendAsync(request).Result)
                {
                    response.EnsureSuccessStatusCode();
                    var json = response.Content.ReadAsStringAsync().Result;
                    var releases = Json.DeserializeObject(json) as object[];
                    if (releases == null) return null;

                    ReleaseInfo best = null;
                    foreach (var releaseItem in releases)
                    {
                        var root = releaseItem as Dictionary<string, object>;
                        if (root == null || GetBool(root, "draft", false) || GetBool(root, "prerelease", false)) continue;
                        var tag = root.ContainsKey("tag_name") ? root["tag_name"] as string : null;
                        if (string.IsNullOrEmpty(tag) || !tag.StartsWith("portable-v", StringComparison.OrdinalIgnoreCase)) continue;

                        var result = new ReleaseInfo { Version = ExtractVersion(tag) };
                        var assets = root.ContainsKey("assets") ? root["assets"] as object[] : null;
                        if (assets == null) continue;
                        foreach (var item in assets)
                        {
                            var asset = item as Dictionary<string, object>;
                            if (asset == null) continue;
                            var name = asset.ContainsKey("name") ? asset["name"] as string : null;
                            var url = asset.ContainsKey("browser_download_url") ? asset["browser_download_url"] as string : null;
                            if (string.Equals(name, manifest.AssetName, StringComparison.OrdinalIgnoreCase)) result.ArchiveUrl = url;
                            if (string.Equals(name, manifest.AssetName + ".sha256", StringComparison.OrdinalIgnoreCase)) result.ChecksumUrl = url;
                        }
                        if (string.IsNullOrEmpty(result.ArchiveUrl) || string.IsNullOrEmpty(result.ChecksumUrl)) continue;
                        if (best == null || CompareVersions(result.Version, best.Version) > 0) best = result;
                    }
                    return best;
                }
            }
        });
    }

    private static string DownloadVerifiedArchive(ReleaseInfo release)
    {
        if (string.IsNullOrEmpty(release.ArchiveUrl)) throw new InvalidDataException("Release archive is missing.");
        if (string.IsNullOrEmpty(release.ChecksumUrl)) throw new InvalidDataException("Release checksum is missing.");

        var archive = Path.Combine(Path.GetTempPath(), "pi-web-portable-" + Guid.NewGuid().ToString("N") + ".zip");
        var checksum = Path.Combine(Path.GetTempPath(), "pi-web-portable-" + Guid.NewGuid().ToString("N") + ".sha256");
        try
        {
            DownloadFile(release.ArchiveUrl, archive);
            DownloadFile(release.ChecksumUrl, checksum);
            VerifyChecksum(archive, checksum);
            return archive;
        }
        catch
        {
            TryDelete(archive);
            throw;
        }
        finally { TryDelete(checksum); }
    }

    private static int VerifyLatestRelease(Manifest manifest)
    {
        string archive = null;
        string staging = null;
        try
        {
            var release = GetLatestRelease(manifest);
            if (release == null) throw new InvalidDataException("No portable release was found.");
            archive = DownloadVerifiedArchive(release);
            staging = CreateShortStagingDirectory(archive);
            ExtractSafely(archive, staging);
            EnsureCompletePackage(staging);

            var downloaded = LoadManifestAt(Path.Combine(staging, "portable-manifest.json"));
            if (CompareVersions(downloaded.PortableVersion, release.Version) != 0)
                throw new InvalidDataException("Release tag and portable manifest versions do not match.");

            Log("Update verification passed for portable version " + release.Version + ".");
            return 0;
        }
        catch (Exception error)
        {
            Log("Update verification failed: " + error);
            return 6;
        }
        finally
        {
            TryDelete(archive);
            TryDeleteDirectory(staging);
        }
    }

    private static int ApplyUpdate(string[] args)
    {
        var target = GetArg(args, "--target");
        var archive = GetArg(args, "--archive");
        var parentPid = GetIntArg(args, "--parent-pid");
        if (string.IsNullOrEmpty(target) || string.IsNullOrEmpty(archive)) return 4;

        try
        {
            target = Path.GetFullPath(target).TrimEnd(Path.DirectorySeparatorChar);
            if (target.Length <= Path.GetPathRoot(target).TrimEnd(Path.DirectorySeparatorChar).Length
                || !File.Exists(Path.Combine(target, "portable-manifest.json"))
                || !File.Exists(Path.Combine(target, "Pi-Web-Portable.exe")))
                throw new InvalidDataException("Update target is not an existing portable installation.");
            if (HasRunningSessions())
                throw new InvalidOperationException("Update deferred: agent sessions are running.");
            WaitForParent(parentPid);
            var staging = CreateShortStagingDirectory(archive);
            try
            {
                ExtractSafely(archive, staging);
                EnsureCompletePackage(staging);
                EnsureCompatibleRuntime(staging);
                var candidate = LoadManifestAt(Path.Combine(staging, "portable-manifest.json"));
                var current = LoadManifestAt(Path.Combine(target, "portable-manifest.json"));
                if (CompareVersions(candidate.PortableVersion, current.PortableVersion) < 0)
                    throw new InvalidDataException("Refusing an older portable package.");
                if (HasRunningSessions())
                    throw new InvalidOperationException("Update deferred: an agent session started while preparing the update.");
                StopManagedServerAt(target);
                WaitForInstalledLaunchers(target);
                ReplacePackage(staging, target, delegate { EnsureCompletePackage(target); EnsureCompatibleRuntime(target); });
                LogTo(Path.Combine(target, "logs", "launcher.log"), "Update installed: " + candidate.PortableVersion);
            }
            finally { TryDeleteDirectory(staging); }
            if (!HasArg(args, "--preserve-archive")) TryDelete(archive);

            var exe = Path.Combine(target, "Pi-Web-Portable.exe");
            if (HasArg(args, "--relaunch") && File.Exists(exe))
            {
                Process.Start(new ProcessStartInfo { FileName = exe, Arguments = "--port " + Port, UseShellExecute = true });
            }
            return 0;
        }
        catch (Exception error)
        {
            LogTo(Path.Combine(target, "logs", "launcher.log"), "Update failed: " + error);
            ShowError("更新失败，已尝试恢复原有版本。详情请查看 logs\\launcher.log。");
            var exe = Path.Combine(target, "Pi-Web-Portable.exe");
            if (HasArg(args, "--relaunch") && File.Exists(exe))
            {
                try { Process.Start(new ProcessStartInfo { FileName = exe, Arguments = "--no-update --port " + Port, UseShellExecute = true }); }
                catch { }
            }
            return 5;
        }
    }

    private static void ExtractSafely(string archive, string destination)
    {
        var maxEntryLength = 0;
        using (var zip = ZipFile.OpenRead(archive))
        {
            foreach (var entry in zip.Entries)
            {
                var normalized = entry.FullName.Replace('\\', '/');
                if (IsUnsafeArchiveEntry(normalized))
                    throw new InvalidDataException("Update archive contains an unsafe path.");
                maxEntryLength = Math.Max(maxEntryLength, normalized.Length);
            }
        }

        var fullDestination = Path.GetFullPath(destination).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (fullDestination.Length + 1 + maxEntryLength >= 248)
            throw new PathTooLongException("Update staging path is too long for Windows.");

        ZipFile.ExtractToDirectory(archive, destination);
    }

    private static bool IsUnsafeArchiveEntry(string entryName)
    {
        if (string.IsNullOrEmpty(entryName) || entryName.IndexOf('\0') >= 0 || entryName.StartsWith("/", StringComparison.Ordinal) || entryName.IndexOf(':') >= 0)
            return true;

        var segments = entryName.Split('/');
        foreach (var segment in segments)
            if (segment == "..") return true;
        return false;
    }

    private static string CreateShortStagingDirectory(string archive)
    {
        var maxEntryLength = 0;
        using (var zip = ZipFile.OpenRead(archive))
        {
            foreach (var entry in zip.Entries)
            {
                var normalized = entry.FullName.Replace('\\', '/');
                if (IsUnsafeArchiveEntry(normalized))
                    throw new InvalidDataException("Update archive contains an unsafe path.");
                maxEntryLength = Math.Max(maxEntryLength, normalized.Length);
            }
        }
        return CreateShortScratchDirectory(maxEntryLength);
    }

    private static string CreateShortScratchDirectory(int maxEntryLength)
    {
        var roots = new List<string>();
        AddScratchRoots(roots, Path.GetDirectoryName(Root));
        AddScratchRoots(roots, Path.GetTempPath());
        AddScratchRoots(roots, Root);

        foreach (var root in roots)
        {
            for (var attempt = 0; attempt < 32; attempt++)
            {
                var name = "p" + Guid.NewGuid().ToString("N").Substring(0, 6);
                var path = Path.Combine(root, name);
                if (path.Length + 1 + maxEntryLength >= 248 || Directory.Exists(path) || File.Exists(path)) continue;
                try
                {
                    Directory.CreateDirectory(path);
                    return path;
                }
                catch (UnauthorizedAccessException) { break; }
                catch (IOException) { }
            }
        }

        throw new IOException("Could not create a short writable staging directory for the update.");
    }

    private static void AddScratchRoots(List<string> roots, string path)
    {
        if (string.IsNullOrEmpty(path)) return;
        var current = new DirectoryInfo(path);
        while (current != null)
        {
            var candidate = current.FullName;
            var found = false;
            foreach (var existing in roots)
                if (string.Equals(existing, candidate, StringComparison.OrdinalIgnoreCase)) { found = true; break; }
            if (!found) roots.Add(candidate);
            current = current.Parent;
        }
    }

    private static string CreateShortBackupDirectory(string target)
    {
        for (var attempt = 0; attempt < 32; attempt++)
        {
            var path = Path.Combine(target, "b" + Guid.NewGuid().ToString("N").Substring(0, 6));
            if (Directory.Exists(path) || File.Exists(path)) continue;
            Directory.CreateDirectory(path);
            return path;
        }
        throw new IOException("Could not create a unique update backup directory.");
    }

    private static void ReplacePackage(string staging, string target, Action validate = null)
    {
        var backup = CreateShortBackupDirectory(target);
        var savedNames = new List<string>();
        var installedNames = new List<string>();
        try
        {
            foreach (var name in ManagedEntries)
            {
                var current = Path.Combine(target, name);
                var saved = Path.Combine(backup, name);
                if (Directory.Exists(current) || File.Exists(current))
                {
                    MoveEntry(current, saved);
                    savedNames.Add(name);
                }
            }

            foreach (var name in ManagedEntries)
            {
                var source = Path.Combine(staging, name);
                var destination = Path.Combine(target, name);
                if (Directory.Exists(source) || File.Exists(source))
                {
                    // Track before copying: a failed copy may leave a partial directory.
                    installedNames.Add(name);
                    CopyEntry(source, destination);
                }
            }
            if (validate != null) validate();
            TryDeleteDirectory(backup);
        }
        catch
        {
            foreach (var name in installedNames) DeleteEntry(Path.Combine(target, name));
            foreach (var name in savedNames)
            {
                var saved = Path.Combine(backup, name);
                var current = Path.Combine(target, name);
                MoveEntry(saved, current);
            }
            TryDeleteDirectory(backup);
            throw;
        }
    }

    private static void MoveEntry(string source, string destination)
    {
        if (Directory.Exists(source)) Directory.Move(source, destination);
        else if (File.Exists(source)) File.Move(source, destination);
    }

    private static void CopyEntry(string source, string destination)
    {
        if (Directory.Exists(source)) CopyDirectory(source, destination);
        else if (File.Exists(source)) File.Copy(source, destination, true);
    }

    private static void DeleteEntry(string path)
    {
        if (Directory.Exists(path)) TryDeleteDirectory(path);
        else TryDelete(path);
    }

    private static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (var file in Directory.GetFiles(source)) File.Copy(file, Path.Combine(destination, Path.GetFileName(file)), true);
        foreach (var directory in Directory.GetDirectories(source)) CopyDirectory(directory, Path.Combine(destination, Path.GetFileName(directory)));
    }

    private static int StopManagedServer()
    {
        StopManagedServerAt(Root);
        return 0;
    }

    private static void StopManagedServerAt(string root)
    {
        var pidPath = Path.Combine(root, "data", "pi-web.pid");
        var text = File.Exists(pidPath) ? File.ReadAllText(pidPath).Trim() : "";
        int pid;
        if (int.TryParse(text, out pid))
        {
            try
            {
                using (var process = Process.GetProcessById(pid))
                {
                    var expected = Path.GetFullPath(Path.Combine(root, "runtime", "node.exe"));
                    if (!string.Equals(Path.GetFullPath(process.MainModule.FileName), expected, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("PID no longer belongs to this portable package.");
                }
                using (var taskkill = Process.Start(new ProcessStartInfo
                {
                    FileName = "taskkill.exe",
                    Arguments = "/PID " + pid + " /T /F",
                    CreateNoWindow = true,
                    UseShellExecute = false,
                })) taskkill.WaitForExit(10000);
            }
            catch (ArgumentException) { }
            catch (Exception error)
            {
                LogTo(Path.Combine(root, "logs", "launcher.log"), "Stop failed: " + error);
                throw;
            }
        }
        TryDelete(pidPath);
    }

    private static bool HasRunningSessions()
    {
        if (!IsPortListening()) return false;
        using (var client = NewLoopbackHttpClient(15000))
        using (var response = client.GetAsync("http://" + Host + ":" + Port + "/api/agent/running").Result)
        {
            response.EnsureSuccessStatusCode();
            var state = Json.DeserializeObject(response.Content.ReadAsStringAsync().Result) as Dictionary<string, object>;
            if (state == null || !state.ContainsKey("runningSessionIds"))
                throw new InvalidDataException("Could not verify running sessions before updating.");
            var ids = state["runningSessionIds"] as object[];
            return ids == null || ids.Length > 0;
        }
    }

    private static void WaitForInstalledLaunchers(string target)
    {
        var exe = Path.GetFullPath(Path.Combine(target, "Pi-Web-Portable.exe"));
        foreach (var process in Process.GetProcessesByName("Pi-Web-Portable"))
        {
            using (process)
            {
                if (process.Id == Process.GetCurrentProcess().Id) continue;
                string path;
                try { path = process.MainModule.FileName; }
                catch { continue; }
                if (string.Equals(Path.GetFullPath(path), exe, StringComparison.OrdinalIgnoreCase)
                    && !process.WaitForExit(30000))
                    throw new IOException("The installed launcher is still running; the original package was preserved.");
            }
        }
    }

    private static Manifest LoadManifest()
    {
        return LoadManifestAt(ManifestPath);
    }

    private static Manifest LoadManifestAt(string path)
    {
        if (!File.Exists(path)) return new Manifest();
        var values = Json.DeserializeObject(File.ReadAllText(path)) as Dictionary<string, object>;
        if (values == null) return new Manifest();
        return new Manifest
        {
            PortableVersion = GetString(values, "portableVersion", "1.0.0"),
            AppVersion = GetString(values, "appVersion", "unknown"),
            Repository = GetString(values, "repository", ""),
            AssetName = GetString(values, "assetName", "pi-web-portable-win-x64.zip"),
            AutoUpdate = GetBool(values, "autoUpdate", true),
            UpdateCheckHours = GetInt(values, "updateCheckHours", 6),
        };
    }

    private static bool ShouldCheckForUpdate(int hours)
    {
        var marker = Path.Combine(DataRoot, "last-update-check.txt");
        DateTime last;
        if (!File.Exists(marker) || !DateTime.TryParse(File.ReadAllText(marker), out last)) return true;
        return DateTime.UtcNow - last.ToUniversalTime() >= TimeSpan.FromHours(Math.Max(1, hours));
    }

    private static void MarkUpdateCheck()
    {
        try { Directory.CreateDirectory(DataRoot); File.WriteAllText(Path.Combine(DataRoot, "last-update-check.txt"), DateTime.UtcNow.ToString("o")); }
        catch { }
    }

    private static void ConfigureNetworkDefaults()
    {
        try
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;
        }
        catch
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        }
        ServicePointManager.DefaultConnectionLimit = 16;
        ServicePointManager.Expect100Continue = false;
        ServicePointManager.MaxServicePointIdleTime = 60000;
    }

    private static HttpClient NewLoopbackHttpClient(int timeoutMs)
    {
        var handler = new HttpClientHandler { UseProxy = false };
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromMilliseconds(timeoutMs) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Pi-Web-Portable/1.0");
        return client;
    }

    private static HttpClient NewRouteHttpClient(NetworkRoute route, int timeoutMs, bool allowAutoRedirect)
    {
        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = allowAutoRedirect,
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
        };
        if (route == null || route.UseSystemProxy)
        {
            handler.UseProxy = true;
        }
        else if (!route.UseProxy)
        {
            handler.UseProxy = false;
        }
        else
        {
            handler.UseProxy = true;
            var proxy = new WebProxy(route.ProxyUri, true);
            if (!string.IsNullOrEmpty(route.ProxyUri.UserInfo))
            {
                var parts = route.ProxyUri.UserInfo.Split(new[] { ':' }, 2);
                var user = Uri.UnescapeDataString(parts[0]);
                var pass = parts.Length > 1 ? Uri.UnescapeDataString(parts[1]) : "";
                proxy.Credentials = new NetworkCredential(user, pass);
            }
            handler.Proxy = proxy;
        }

        var client = new HttpClient(handler)
        {
            Timeout = timeoutMs <= 0 ? Timeout.InfiniteTimeSpan : TimeSpan.FromMilliseconds(timeoutMs),
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Pi-Web-Portable/1.0");
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        return client;
    }

    private static List<NetworkRoute> BuildNetworkRoutes(string targetUrl)
    {
        Uri targetUri;
        if (Uri.TryCreate(targetUrl, UriKind.Absolute, out targetUri) && targetUri.IsLoopback)
        {
            return new List<NetworkRoute> { NetworkRoute.Direct() };
        }

        var routes = new List<NetworkRoute>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Action<NetworkRoute> add = delegate(NetworkRoute candidate)
        {
            if (candidate == null || !seen.Add(candidate.Key)) return;
            routes.Add(candidate);
        };

        if (PreferredRoute != null) add(PreferredRoute);

        // 1. Explicit proxy environment variables (HTTPS_PROXY / HTTP_PROXY / ALL_PROXY).
        foreach (var name in new[] { "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy" })
        {
            var proxyUri = ParseHttpProxyUri(Environment.GetEnvironmentVariable(name));
            if (proxyUri != null) add(NetworkRoute.Proxy("env " + name + " (" + FormatProxyHost(proxyUri) + ")", proxyUri));
        }

        // 2. Pi Web's configured httpProxy in ~/.pi/agent/settings.json.
        var configuredProxy = ReadPiSettingsHttpProxy();
        if (configuredProxy != null) add(NetworkRoute.Proxy("pi-settings (" + FormatProxyHost(configuredProxy) + ")", configuredProxy));

        // 3. Windows system proxy if configured for GitHub.
        var systemProxyUri = GetSystemProxyForGitHub();
        if (systemProxyUri != null)
        {
            add(NetworkRoute.Proxy("system proxy (" + FormatProxyHost(systemProxyUri) + ")", systemProxyUri));
        }

        // 4. Live common local proxy ports (e.g. v2rayN 10808, Clash 7890/7897, gh-turbo 18110).
        foreach (var port in CommonLocalProxyPorts)
        {
            if (!IsLocalPortListening(port)) continue;
            var localProxy = new Uri("http://127.0.0.1:" + port + "/");
            add(NetworkRoute.Proxy("local proxy 127.0.0.1:" + port, localProxy));
        }

        // 5. Direct connection fallback.
        add(NetworkRoute.Direct());
        return routes;
    }

    private static Uri ParseHttpProxyUri(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var text = raw.Trim();
        if (text.IndexOf("://", StringComparison.Ordinal) < 0) text = "http://" + text;
        Uri uri;
        if (!Uri.TryCreate(text, UriKind.Absolute, out uri)) return null;
        if (!string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase)
            && !string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            return null;
        if (string.IsNullOrEmpty(uri.Host) || uri.Port <= 0) return null;
        return uri;
    }

    private static string FormatProxyHost(Uri proxyUri)
    {
        return proxyUri.Host + ":" + proxyUri.Port;
    }

    private static Uri ReadPiSettingsHttpProxy()
    {
        try
        {
            var agentDir = Environment.GetEnvironmentVariable("PI_CODING_AGENT_DIR");
            if (string.IsNullOrWhiteSpace(agentDir))
            {
                var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                if (string.IsNullOrWhiteSpace(home)) return null;
                agentDir = Path.Combine(home, ".pi", "agent");
            }
            var settingsPath = Path.Combine(agentDir, "settings.json");
            if (!File.Exists(settingsPath)) return null;
            var raw = File.ReadAllText(settingsPath, Encoding.UTF8).TrimStart('\uFEFF');
            var values = Json.DeserializeObject(raw) as Dictionary<string, object>;
            if (values == null || !values.ContainsKey("httpProxy")) return null;
            return ParseHttpProxyUri(values["httpProxy"] as string);
        }
        catch
        {
            return null;
        }
    }

    private static Uri GetSystemProxyForGitHub()
    {
        try
        {
            var proxy = WebRequest.GetSystemWebProxy();
            if (proxy == null) return null;
            var probe = new Uri("https://github.com/");
            if (proxy.IsBypassed(probe)) return null;
            var resolved = proxy.GetProxy(probe);
            if (resolved == null || string.Equals(resolved.Host, probe.Host, StringComparison.OrdinalIgnoreCase)) return null;
            return ParseHttpProxyUri(resolved.AbsoluteUri);
        }
        catch
        {
            return null;
        }
    }

    private static bool IsLocalPortListening(int port)
    {
        try
        {
            using (var client = new TcpClient())
            {
                var task = client.ConnectAsync("127.0.0.1", port);
                return task.Wait(150) && client.Connected;
            }
        }
        catch
        {
            return false;
        }
    }

    private static T ExecuteWithRoutes<T>(string operation, Func<NetworkRoute, T> action)
    {
        var routes = BuildNetworkRoutes("https://github.com/");
        Exception lastError = null;
        foreach (var route in routes)
        {
            for (var attempt = 0; attempt < 2; attempt++)
            {
                try
                {
                    var result = action(route);
                    if (PreferredRoute == null || !string.Equals(PreferredRoute.Key, route.Key, StringComparison.OrdinalIgnoreCase))
                    {
                        PreferredRoute = route;
                        Log("Update network route selected: " + route.Name + ".");
                    }
                    return result;
                }
                catch (Exception error)
                {
                    lastError = error;
                    Log("Route " + route.Name + " failed during " + operation + " (attempt " + (attempt + 1) + "): " + DescribeError(error));
                    if (attempt == 0) Thread.Sleep(500);
                }
            }
        }
        throw lastError ?? new IOException("All update network routes failed during " + operation + ".");
    }

    private static string DescribeError(Exception error)
    {
        var current = error;
        var agg = current as AggregateException;
        if (agg != null)
        {
            agg = agg.Flatten();
            if (agg.InnerExceptions.Count > 0) current = agg.InnerExceptions[0];
        }
        while (current.InnerException != null) current = current.InnerException;
        return current.GetType().Name + ": " + current.Message;
    }

    private static HttpResponseMessage SendFollowingRedirects(
        HttpClient client,
        string url,
        long rangeFrom,
        CancellationToken headersToken)
    {
        var currentUrl = url;
        for (var hops = 0; hops <= 8; hops++)
        {
            var request = new HttpRequestMessage(HttpMethod.Get, currentUrl);
            if (rangeFrom > 0) request.Headers.Range = new RangeHeaderValue(rangeFrom, null);
            var response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, headersToken).GetAwaiter().GetResult();
            var code = (int)response.StatusCode;
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308)
            {
                var location = response.Headers.Location;
                response.Dispose();
                if (location == null) throw new HttpRequestException("Redirect response missing Location header.");
                currentUrl = location.IsAbsoluteUri
                    ? location.AbsoluteUri
                    : new Uri(new Uri(currentUrl), location).AbsoluteUri;
                continue;
            }
            return response;
        }
        throw new HttpRequestException("Too many redirects while downloading update.");
    }

    private static void DownloadFile(string url, string destination)
    {
        var partPath = destination + ".part";
        TryDelete(partPath);
        var routes = BuildNetworkRoutes(url);
        var routeIndex = 0;
        var stalledOnRoute = 0;
        var totalAttempts = 0;
        var overallDeadline = DateTime.UtcNow.AddMinutes(30);
        Exception lastError = null;

        try
        {
            while (DateTime.UtcNow < overallDeadline && totalAttempts < 24)
            {
                var route = routes[routeIndex % routes.Count];
                totalAttempts++;
                var existingBefore = File.Exists(partPath) ? new FileInfo(partPath).Length : 0L;
                long gained = 0;
                try
                {
                    using (var client = NewRouteHttpClient(route, 0, false))
                    using (var headerCts = new CancellationTokenSource(TimeSpan.FromSeconds(45)))
                    using (var response = SendFollowingRedirects(client, url, existingBefore, headerCts.Token))
                    {
                        var status = response.StatusCode;
                        if (status == HttpStatusCode.RequestedRangeNotSatisfiable && existingBefore > 0)
                        {
                            var totalFrom416 = response.Content.Headers.ContentRange != null
                                ? response.Content.Headers.ContentRange.Length
                                : null;
                            if (totalFrom416.HasValue && totalFrom416.Value == existingBefore)
                            {
                                MovePartToDestination(partPath, destination);
                                return;
                            }
                            TryDelete(partPath);
                            throw new IOException("Server rejected range offset " + existingBefore + "; restarting download.");
                        }

                        response.EnsureSuccessStatusCode();

                        var append = false;
                        long expectedTotal = -1;
                        if (status == HttpStatusCode.PartialContent && existingBefore > 0)
                        {
                            var range = response.Content.Headers.ContentRange;
                            if (range != null && range.From.HasValue && range.From.Value == existingBefore)
                            {
                                append = true;
                                if (range.Length.HasValue) expectedTotal = range.Length.Value;
                            }
                            else
                            {
                                TryDelete(partPath);
                                existingBefore = 0;
                            }
                        }
                        else
                        {
                            existingBefore = 0;
                            if (response.Content.Headers.ContentLength.HasValue)
                            {
                                expectedTotal = response.Content.Headers.ContentLength.Value;
                            }
                        }

                        var mode = append ? FileMode.Append : FileMode.Create;
                        using (var input = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                        using (var output = new FileStream(partPath, mode, FileAccess.Write, FileShare.None, 81920))
                        {
                            var buffer = new byte[81920];
                            while (true)
                            {
                                var remainingOverall = overallDeadline - DateTime.UtcNow;
                                if (remainingOverall <= TimeSpan.Zero)
                                    throw new TimeoutException("Download exceeded overall time limit.");
                                var idleSeconds = Math.Min(45.0, remainingOverall.TotalSeconds);
                                using (var idleCts = new CancellationTokenSource(TimeSpan.FromSeconds(idleSeconds)))
                                {
                                    var count = input.ReadAsync(buffer, 0, buffer.Length, idleCts.Token).GetAwaiter().GetResult();
                                    if (count == 0) break;
                                    output.Write(buffer, 0, count);
                                    gained += count;
                                }
                            }
                        }

                        var finalSize = existingBefore + gained;
                        if (expectedTotal >= 0 && finalSize < expectedTotal)
                        {
                            throw new IOException("Unexpected EOF after " + finalSize + " of " + expectedTotal + " bytes.");
                        }

                        if (!new Uri(url).IsLoopback && (PreferredRoute == null || !string.Equals(PreferredRoute.Key, route.Key, StringComparison.OrdinalIgnoreCase)))
                        {
                            PreferredRoute = route;
                            Log("Update download route selected: " + route.Name + ".");
                        }

                        MovePartToDestination(partPath, destination);
                        return;
                    }
                }
                catch (Exception error)
                {
                    lastError = error;
                    var saved = File.Exists(partPath) ? new FileInfo(partPath).Length : 0L;
                    if (gained > 0)
                    {
                        stalledOnRoute = 0;
                        Log("Download interrupted on " + route.Name + " (" + DescribeError(error) + "); resuming from " + saved + " bytes.");
                    }
                    else
                    {
                        stalledOnRoute++;
                        Log("Download stalled on " + route.Name + " (" + DescribeError(error) + "); saved " + saved + " bytes.");
                        if (stalledOnRoute >= 2)
                        {
                            stalledOnRoute = 0;
                            routeIndex++;
                            if (routeIndex >= routes.Count * 2) break;
                            Log("Switching update download route to " + routes[routeIndex % routes.Count].Name + ".");
                        }
                    }
                    Thread.Sleep(Math.Min(4000, 700 * Math.Max(1, stalledOnRoute)));
                }
            }
            throw lastError ?? new IOException("Download failed after multiple attempts.");
        }
        catch
        {
            TryDelete(partPath);
            TryDelete(destination);
            throw;
        }
    }

    private static void MovePartToDestination(string partPath, string destination)
    {
        TryDelete(destination);
        File.Move(partPath, destination);
    }

    private static void SelfTestDownloadResume()
    {
        var payload = new byte[256 * 1024];
        for (var i = 0; i < payload.Length; i++) payload[i] = (byte)(i % 251);
        var splitAt = payload.Length / 2;
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var tempFile = Path.Combine(Path.GetTempPath(), "pi-web-resume-test-" + Guid.NewGuid().ToString("N") + ".bin");
        var sawRange = false;
        var serverTask = Task.Run(delegate
        {
            try
            {
                for (var req = 0; req < 2; req++)
                {
                    using (var client = listener.AcceptTcpClient())
                    using (var stream = client.GetStream())
                    {
                        client.ReceiveTimeout = 5000;
                        var requestText = ReadHttpRequestHeaders(stream);
                        var match = Regex.Match(requestText, @"^Range:\s*bytes=(\d+)-", RegexOptions.IgnoreCase | RegexOptions.Multiline);
                        if (match.Success)
                        {
                            sawRange = true;
                            var from = int.Parse(match.Groups[1].Value);
                            var remaining = payload.Length - from;
                            var header = "HTTP/1.1 206 Partial Content\r\n"
                                + "Content-Range: bytes " + from + "-" + (payload.Length - 1) + "/" + payload.Length + "\r\n"
                                + "Content-Length: " + remaining + "\r\n"
                                + "Connection: close\r\n\r\n";
                            var headerBytes = Encoding.ASCII.GetBytes(header);
                            stream.Write(headerBytes, 0, headerBytes.Length);
                            stream.Write(payload, from, remaining);
                            stream.Flush();
                        }
                        else
                        {
                            // Intentionally drop halfway to verify Range resume.
                            var header = "HTTP/1.1 200 OK\r\n"
                                + "Content-Length: " + payload.Length + "\r\n"
                                + "Connection: close\r\n\r\n";
                            var headerBytes = Encoding.ASCII.GetBytes(header);
                            stream.Write(headerBytes, 0, headerBytes.Length);
                            stream.Write(payload, 0, splitAt);
                            stream.Flush();
                        }
                    }
                }
            }
            catch { }
        });

        try
        {
            DownloadFile("http://127.0.0.1:" + port + "/test.zip", tempFile);
            serverTask.Wait(5000);
            if (!sawRange) throw new InvalidDataException("Download resume self-test did not send a Range request.");
            var actual = File.ReadAllBytes(tempFile);
            if (actual.Length != payload.Length) throw new InvalidDataException("Download resume self-test length mismatch.");
            for (var i = 0; i < payload.Length; i++)
            {
                if (actual[i] != payload[i]) throw new InvalidDataException("Download resume self-test content mismatch at byte " + i + ".");
            }
        }
        finally
        {
            try { listener.Stop(); } catch { }
            TryDelete(tempFile);
            TryDelete(tempFile + ".part");
        }
    }

    private static string ReadHttpRequestHeaders(NetworkStream stream)
    {
        var buf = new byte[4096];
        var total = 0;
        var sb = new StringBuilder();
        while (total < buf.Length)
        {
            var n = stream.Read(buf, total, buf.Length - total);
            if (n <= 0) break;
            sb.Append(Encoding.ASCII.GetString(buf, total, n));
            total += n;
            if (sb.ToString().IndexOf("\r\n\r\n", StringComparison.Ordinal) >= 0) break;
        }
        return sb.ToString();
    }

    private static void VerifyChecksum(string archive, string checksumFile)
    {
        var expectedMatch = Regex.Match(File.ReadAllText(checksumFile), "[a-fA-F0-9]{64}");
        if (!expectedMatch.Success) throw new InvalidDataException("Checksum file is invalid.");
        using (var sha = SHA256.Create())
        using (var input = File.OpenRead(archive))
        {
            var actual = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
            if (!string.Equals(actual, expectedMatch.Value.ToLowerInvariant(), StringComparison.Ordinal)) throw new InvalidDataException("Update checksum mismatch.");
        }
    }

    private static string ExtractVersion(string text)
    {
        var match = Regex.Match(text ?? "", "(\\d+\\.\\d+(?:\\.\\d+){0,2})");
        return match.Success ? match.Groups[1].Value : "0.0.0";
    }

    private static int CompareVersions(string left, string right)
    {
        Version a, b;
        if (!Version.TryParse(NormalizeVersion(left), out a)) a = new Version(0, 0, 0, 0);
        if (!Version.TryParse(NormalizeVersion(right), out b)) b = new Version(0, 0, 0, 0);
        return a.CompareTo(b);
    }

    private static string NormalizeVersion(string value)
    {
        var parts = ExtractVersion(value).Split('.');
        var normalized = new List<string>(parts);
        while (normalized.Count < 4) normalized.Add("0");
        return string.Join(".", normalized.ToArray());
    }

    private static async Task PumpAsync(StreamReader reader, string path)
    {
        try
        {
            using (var writer = new StreamWriter(new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), Encoding.UTF8))
            {
                string line;
                while ((line = await reader.ReadLineAsync()) != null) { writer.WriteLine(line); writer.Flush(); }
            }
        }
        catch (Exception error) { Log("Log pump failed: " + error); }
    }

    private static void OpenBrowser(string url)
    {
        try { Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true }); }
        catch (Exception error) { Log("Could not open browser: " + error); }
    }

    private static void WaitForParent(int pid)
    {
        if (pid <= 0) return;
        try
        {
            using (var parent = Process.GetProcessById(pid))
                if (!parent.WaitForExit(60000)) throw new IOException("The parent launcher did not exit.");
        }
        catch (ArgumentException) { }
    }

    private static void TryKill(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                using (var taskkill = Process.Start(new ProcessStartInfo { FileName = "taskkill.exe", Arguments = "/PID " + process.Id + " /T /F", CreateNoWindow = true, UseShellExecute = false })) taskkill.WaitForExit(10000);
            }
        }
        catch { }
    }

    private static bool HasArg(string[] args, string name)
    {
        foreach (var arg in args) if (string.Equals(arg, name, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    private static string GetArg(string[] args, string name)
    {
        for (var i = 0; i + 1 < args.Length; i++) if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
        return null;
    }

    private static int GetIntArg(string[] args, string name)
    {
        int value;
        return int.TryParse(GetArg(args, name), out value) ? value : 0;
    }

    private static string Quote(string value)
    {
        return "\"" + (value ?? "").Replace("\"", "\\\"") + "\"";
    }

    private static string GetString(Dictionary<string, object> values, string key, string fallback)
    {
        return values.ContainsKey(key) && values[key] != null ? Convert.ToString(values[key]) : fallback;
    }

    private static bool GetBool(Dictionary<string, object> values, string key, bool fallback)
    {
        return values.ContainsKey(key) && values[key] != null ? Convert.ToBoolean(values[key]) : fallback;
    }

    private static int GetInt(Dictionary<string, object> values, string key, int fallback)
    {
        try { return values.ContainsKey(key) && values[key] != null ? Convert.ToInt32(values[key]) : fallback; }
        catch { return fallback; }
    }

    private static void ShowError(string message)
    {
        if (NonInteractive) { Log(message); return; }
        try { MessageBox.Show(message, "Pi Web 便携版", MessageBoxButtons.OK, MessageBoxIcon.Error); }
        catch { }
    }

    private static void ShowInfo(string message)
    {
        if (NonInteractive) { Log(message); return; }
        try { MessageBox.Show(message, "Pi Web 便携版", MessageBoxButtons.OK, MessageBoxIcon.Information); }
        catch { }
    }

    private static void Log(string message) { LogTo(Path.Combine(LogsRoot, "launcher.log"), message); }

    private static void LogTo(string path, string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine, Encoding.UTF8);
        }
        catch { }
    }

    private static void TryDelete(string path) { try { if (!string.IsNullOrEmpty(path) && File.Exists(path)) File.Delete(path); } catch { } }

    private static void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, true); } catch { }
    }

    private sealed class Manifest
    {
        public string PortableVersion;
        public string AppVersion;
        public string Repository;
        public string AssetName;
        public bool AutoUpdate;
        public int UpdateCheckHours;
    }

    private sealed class ReleaseInfo
    {
        public string Version;
        public string ArchiveUrl;
        public string ChecksumUrl;
    }

    private sealed class NetworkRoute
    {
        public string Key;
        public string Name;
        public bool UseProxy;
        public bool UseSystemProxy;
        public Uri ProxyUri;

        public static NetworkRoute Direct()
        {
            return new NetworkRoute { Key = "direct", Name = "direct", UseProxy = false, UseSystemProxy = false };
        }

        public static NetworkRoute Proxy(string name, Uri proxyUri)
        {
            return new NetworkRoute
            {
                Key = "proxy:" + proxyUri.Scheme.ToLowerInvariant() + "://" + proxyUri.Host.ToLowerInvariant() + ":" + proxyUri.Port,
                Name = name,
                UseProxy = true,
                UseSystemProxy = false,
                ProxyUri = proxyUri,
            };
        }
    }
}
