using System;
using System.Collections.Generic;

namespace Sitrep.Transport
{
    /// <summary>A connection turned away before it was opened: which header was refused, and what it said.</summary>
    public sealed class HandshakeRefusal
    {
        private const int LongestShown = 120;

        internal HandshakeRefusal(string header, string? value)
        {
            Header = header;
            Address = Printable(value);
        }

        /// <summary><c>Origin</c> or <c>Host</c>.</summary>
        public string Header { get; }

        /// <summary>The refused header, cut short and with anything unprintable replaced, so it is safe in a log line. Empty when the header was missing or blank.</summary>
        public string Address { get; }

        private static string Printable(string? value)
        {
            var text = value ?? string.Empty;
            var chars = text.Substring(0, Math.Min(text.Length, LongestShown)).ToCharArray();
            for (var i = 0; i < chars.Length; i++)
            {
                if (chars[i] < ' ' || chars[i] > '~')
                {
                    chars[i] = '?';
                }
            }

            return new string(chars);
        }
    }

    /// <summary>
    /// Which web pages may open the telemetry socket. The socket carries commands as well as
    /// telemetry, and a browser lets any page it has open connect to any address it can reach,
    /// saying only where the page came from in <c>Origin</c>.
    ///
    /// <para>A page is accepted when it came from this computer, the player's own network, the
    /// public Gonogo site or an address the player has added. A program that is not a browser
    /// sends no <c>Origin</c> and is accepted.</para>
    ///
    /// <para><c>Host</c> is checked as well, because a site can point its own name at a private
    /// address after its page has loaded. No outside site can do that to an IP address or a
    /// local name.</para>
    /// </summary>
    public sealed class HandshakeRules
    {
        /// <summary>Where the released and release-candidate apps are served from.</summary>
        public const string PublicAppOrigin = "https://ksp-gonogo.github.io";

        private const string Http = "http://";
        private const string Https = "https://";

        private readonly List<KeyValuePair<string, int?>> _added = new List<KeyValuePair<string, int?>>();
        private readonly List<string> _unusable = new List<string>();

        /// <param name="addedAddresses">
        /// Further addresses the app is served from, separated by commas or spaces, each a name
        /// or an IP address with an optional port: <c>gonogo.example.com, 203.0.113.9:8080</c>.
        /// One without a port matches every port. There is no scheme to give, because the
        /// settings file cannot hold <c>//</c>, so http and https both match.
        /// </param>
        public HandshakeRules(string? addedAddresses = null)
        {
            foreach (var entry in (addedAddresses ?? string.Empty).Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (LocalAddress.TryParse(entry, out var name, out var port))
                {
                    _added.Add(new KeyValuePair<string, int?>(name, port));
                }
                else
                {
                    _unusable.Add(new HandshakeRefusal("Origin", entry).Address);
                }
            }
        }

        /// <summary>The added entries that are not an address, and so allow nothing.</summary>
        public IReadOnlyList<string> Unusable => _unusable;

        /// <summary>Why a request with these headers may not open the socket, or null when it may. A null argument is a header that was not sent.</summary>
        public HandshakeRefusal? RefusalOf(string? origin, string? host)
        {
            if (origin != null && !AllowsOrigin(origin.Trim()))
            {
                return new HandshakeRefusal("Origin", origin.Trim());
            }

            return AllowsHost(host?.Trim()) ? null : new HandshakeRefusal("Host", host?.Trim());
        }

        private bool AllowsOrigin(string origin)
        {
            if (string.Equals(origin, PublicAppOrigin, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            var secure = origin.StartsWith(Https, StringComparison.OrdinalIgnoreCase);
            if (!secure && !origin.StartsWith(Http, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            var authority = origin.Substring(secure ? Https.Length : Http.Length);
            var defaultPort = secure ? 443 : 80;
            if (!LocalAddress.TryParse(authority, out var name, out var port))
            {
                return false;
            }

            if (LocalAddress.IsLocalName(name) || LocalAddress.IsPrivateIpAddress(name))
            {
                return true;
            }

            foreach (var added in _added)
            {
                if (added.Key == name && (added.Value == null || added.Value == (port ?? defaultPort)))
                {
                    return true;
                }
            }

            return false;
        }

        /*
         * The port of an added address is the page's, not this socket's, so only
         * its name is compared here.
         */
        private bool AllowsHost(string? host)
        {
            if (!LocalAddress.TryParse(host, out var name, out _))
            {
                return false;
            }

            return LocalAddress.IsIpAddress(name) ||
                LocalAddress.IsLocalName(name) ||
                _added.Exists(added => added.Key == name);
        }
    }
}
