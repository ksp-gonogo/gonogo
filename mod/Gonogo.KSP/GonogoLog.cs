using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.CompilerServices;
using Sitrep.Contract;
using Sitrep.Host;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The only writer of the plugin's lines to KSP.log, and the only owner of
    /// the "[Gonogo] " prefix: no other code in the shipped mod calls
    /// <c>Debug.Log</c>. A subsystem passes a short tag and the line reads
    /// "[Gonogo] tag: message". An exception is folded onto that one line
    /// (type, message, first frame). The first time a call site reports an
    /// exception, the full stack trace follows on a second prefixed line.
    /// A line written off the main thread is held until the next
    /// <see cref="DrainOnMain"/>, so Unity's log is only ever called from the
    /// main thread (see <see cref="MainThreadLog{TLevel}"/>).
    /// </summary>
    internal static class GonogoLog
    {
        private const string Prefix = "[Gonogo] ";

        private static readonly LogLimiter Limiter = new LogLimiter();
        private static readonly HashSet<string> TracedSites = new HashSet<string>(StringComparer.Ordinal);

        private static readonly MainThreadLog<LogType> Lines = new MainThreadLog<LogType>(
            WriteToUnity,
            dropped => (LogType.Warning, Prefix + dropped + " log lines written off the main thread were dropped"),
            capacity: 1000);

        /// <summary>Makes the calling thread the one Unity's log is written from; called once from the addon's Awake.</summary>
        public static void BindMainThread()
        {
            Lines.BindMainThread();
        }

        /// <summary>Writes every line queued from other threads, in order. Called every frame and at shutdown.</summary>
        public static void DrainOnMain()
        {
            Lines.Drain();
        }

        /// <summary>An informational line from the subsystem named <paramref name="tag"/>.</summary>
        public static void Info(string tag, string message)
        {
            Emit(LogType.Log, Compose(tag, message));
        }

        /// <summary>A warning from the subsystem named <paramref name="tag"/>.</summary>
        public static void Warn(string tag, string message)
        {
            Emit(LogType.Warning, Compose(tag, message));
        }

        /// <summary>An error from the subsystem named <paramref name="tag"/>.</summary>
        public static void Error(string tag, string message)
        {
            Emit(LogType.Error, Compose(tag, message));
        }

        /// <summary>A warning about <paramref name="ex"/>, logged every time it fires.</summary>
        public static void Warn(
            string message,
            Exception ex,
            [CallerFilePath] string file = "",
            [CallerLineNumber] int line = 0)
        {
            Write(LogType.Warning, message, ex, SiteKey(file, line), limited: false);
        }

        /// <summary>An error about <paramref name="ex"/>, logged every time it fires.</summary>
        public static void Error(
            string message,
            Exception ex,
            [CallerFilePath] string file = "",
            [CallerLineNumber] int line = 0)
        {
            Write(LogType.Error, message, ex, SiteKey(file, line), limited: false);
        }

        /// <summary>
        /// A warning from a call site that can fire every tick: the first
        /// occurrence in full, then at most one line a minute carrying how many
        /// were held back. Each call site is limited on its own, so a site that
        /// loops over parts shares one budget across all of them unless it
        /// passes <paramref name="key"/>, a fixed name for what is failing
        /// (a topic, a field) that gives each its own.
        /// </summary>
        public static void WarnLimited(
            string message,
            Exception? ex = null,
            string? key = null,
            [CallerFilePath] string file = "",
            [CallerLineNumber] int line = 0)
        {
            Write(LogType.Warning, message, ex, SiteKey(file, line), limited: true, key);
        }

        /// <summary>As <see cref="WarnLimited"/>, at error level.</summary>
        public static void ErrorLimited(
            string message,
            Exception? ex = null,
            string? key = null,
            [CallerFilePath] string file = "",
            [CallerLineNumber] int line = 0)
        {
            Write(LogType.Error, message, ex, SiteKey(file, line), limited: true, key);
        }

        /// <summary>
        /// Carries a diagnostic from the host or from an Uplink to KSP.log as a
        /// warning, with the install and home folders taken out of it.
        /// </summary>
        public static void Sink(string message)
        {
            Emit(LogType.Warning, Compose(null, message));
        }

        /// <summary>
        /// Carries an informational line from the host (a connection, an Uplink
        /// loaded) to KSP.log at info level, with the install and home folders
        /// taken out of it.
        /// </summary>
        public static void SinkInfo(string message)
        {
            Emit(LogType.Log, Compose(null, message));
        }

        /// <summary>Carries a line an Uplink wrote through <c>IUplinkHost.Log</c> to KSP.log at its level.</summary>
        public static void Uplink(UplinkLogLevel level, string tag, string message)
        {
            switch (level)
            {
                case UplinkLogLevel.Error:
                    Error(tag, message);
                    break;
                case UplinkLogLevel.Warn:
                    Warn(tag, message);
                    break;
                default:
                    Info(tag, message);
                    break;
            }
        }

        private static string Compose(string? tag, string message)
        {
            string head = string.IsNullOrEmpty(tag) ? Prefix : Prefix + tag + ": ";
            return head + PathRedactor.Redact(message);
        }

        private static void Write(LogType type, string message, Exception? ex, string site, bool limited, string? key = null)
        {
            int held = 0;
            // The exception type joins the key so two different faults at one
            // site each get their first line.
            if (limited && !Limiter.ShouldLog(site + key + ex?.GetType().Name, out held))
            {
                return;
            }

            string line = LogLimiter.Compose(message, held);
            if (ex != null)
            {
                line += ": " + ExceptionLine.Describe(ex);
            }

            Emit(type, Prefix + PathRedactor.Redact(line));

            if (ex != null && FirstTraceFor(site))
            {
                Emit(type, Prefix + PathRedactor.Redact("trace of the line above (" + site + "): " + OneLine(ex.ToString())));
            }
        }

        private static bool FirstTraceFor(string site)
        {
            lock (TracedSites)
            {
                return TracedSites.Add(site);
            }
        }

        /// <summary>Takes every line in place of Unity's log, which a headless test cannot call.</summary>
        internal static Action<LogType, string>? Capture { get; set; }

        private static void Emit(LogType type, string text)
        {
            Lines.Write(type, text);
        }

        private static void WriteToUnity(LogType type, string text)
        {
            if (Capture != null)
            {
                Capture(type, text);
                return;
            }

            switch (type)
            {
                case LogType.Error:
                    Debug.LogError(text);
                    break;
                case LogType.Warning:
                    Debug.LogWarning(text);
                    break;
                default:
                    Debug.Log(text);
                    break;
            }
        }

        private static string OneLine(string text)
        {
            return text.Replace("\r\n", " | ").Replace('\n', '|').Replace('\r', '|');
        }

        private static string SiteKey(string file, int line)
        {
            return Path.GetFileName(file) + ":" + line;
        }
    }
}
