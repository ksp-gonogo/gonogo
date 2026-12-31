using System;
using System.Collections.Generic;
using Sitrep.Transport;

namespace Sitrep.Host
{
    /// <summary>
    /// The log line for a connection the telemetry socket turned away. A page that keeps trying,
    /// or one that tries under many names, writes a bounded number of lines: each of the first
    /// few addresses has a line of its own per interval, and every later one shares a single line.
    /// </summary>
    internal sealed class HandshakeRefusalLog
    {
        /// <summary>The row of the settings file that adds addresses to the ones the socket answers.</summary>
        internal const string AllowedAddressesRow = "SOCKET/allowedAddresses";

        internal const int AddressesNamed = 8;
        internal const double IntervalSeconds = 600;

        private const string Setting =
            "add its name, without http:// or https://, to allowedAddresses in the SOCKET block of GameData/Gonogo/PluginData/gonogo.cfg and restart KSP";

        private readonly LogLimiter _limiter;
        private readonly HashSet<string> _named = new HashSet<string>(StringComparer.Ordinal);

        internal HandshakeRefusalLog(Func<double>? nowSeconds = null)
        {
            _limiter = new LogLimiter(nowSeconds, IntervalSeconds);
        }

        /// <summary>The line to write for this refusal, or null while the limit holds it back.</summary>
        internal string? LineFor(HandshakeRefusal refusal)
        {
            var key = refusal.Header + " " + refusal.Address;
            lock (_named)
            {
                if (!_named.Contains(key) && (_named.Count >= AddressesNamed || !_named.Add(key)))
                {
                    key = "any other address";
                }
            }

            return _limiter.ShouldLog(key, out var held) ? LogLimiter.Compose(Describe(refusal), held) : null;
        }

        private static string Describe(HandshakeRefusal refusal)
        {
            var address = refusal.Address.Length == 0 ? "(none given)" : refusal.Address;
            return refusal.Header == "Host"
                ? "refused a connection addressed to " + address + ", which is not an IP address or a local name. If you gave this computer that name, " + Setting
                : "refused a connection from a web page at " + address + ", which is not an address Gonogo is served from. If you serve Gonogo there, " + Setting;
        }
    }
}
