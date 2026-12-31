using System;
using System.Globalization;
using System.Net;
using System.Net.Sockets;

namespace Sitrep.Transport
{
    /// <summary>
    /// The host part of an <c>Origin</c> or <c>Host</c> header, and whether it names a computer
    /// on the player's own network. A public web address that has been pointed at this computer
    /// is still a public name, so it is not local however it resolves.
    /// </summary>
    public static class LocalAddress
    {
        /// <summary>
        /// Splits <c>name</c>, <c>name:port</c> or <c>[ipv6]:port</c>. Returns false for anything
        /// else, such as a path, a user name or a character that no host name has.
        /// <paramref name="name"/> comes back in lower case without brackets.
        /// </summary>
        public static bool TryParse(string? text, out string name, out int? port)
        {
            name = string.Empty;
            port = null;
            if (string.IsNullOrEmpty(text))
            {
                return false;
            }

            string rest;
            if (text![0] == '[')
            {
                var close = text.IndexOf(']');
                if (close < 0 || !IPAddress.TryParse(text.Substring(1, close - 1), out var ip) ||
                    ip.AddressFamily != AddressFamily.InterNetworkV6)
                {
                    return false;
                }

                name = text.Substring(1, close - 1).ToLowerInvariant();
                rest = text.Substring(close + 1);
            }
            else
            {
                var colon = text.IndexOf(':');
                name = (colon < 0 ? text : text.Substring(0, colon)).ToLowerInvariant();
                rest = colon < 0 ? string.Empty : text.Substring(colon);
                if (!IsName(name))
                {
                    return false;
                }
            }

            if (rest.Length == 0)
            {
                return true;
            }

            if (rest[0] != ':' ||
                !ushort.TryParse(rest.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out var number))
            {
                return false;
            }

            port = number;
            return true;
        }

        /// <summary>Whether a name from <see cref="TryParse"/> is an IP address of any kind.</summary>
        public static bool IsIpAddress(string name) => IPAddress.TryParse(name, out _);

        /*
         * Home networks give these endings to their computers and nobody can
         * register a public name under any of them, so one leaves this list if
         * it is ever added to the public root zone, which could happen to .lan,
         * .home and .localdomain because only the others are reserved for good.
         */
        private static readonly string[] PrivateEndings =
        {
            ".local", ".localhost", ".home.arpa", ".internal", ".lan", ".home", ".localdomain",
        };

        /// <summary>Whether a name from <see cref="TryParse"/> is one only a private network can hand out: a single label such as <c>localhost</c> or a computer's name, or one with an ending that has no public names.</summary>
        public static bool IsLocalName(string name) =>
            !IsIpAddress(name) &&
            (name.IndexOf('.') < 0 ||
                Array.Exists(PrivateEndings, ending => name.EndsWith(ending, StringComparison.Ordinal)));

        /// <summary>Whether a name from <see cref="TryParse"/> is a loopback, private or link-local IP address, or one in 100.64.0.0/10, which a private overlay network such as Tailscale gives its computers.</summary>
        public static bool IsPrivateIpAddress(string name)
        {
            if (!IPAddress.TryParse(name, out var ip))
            {
                return false;
            }

            if (ip.IsIPv4MappedToIPv6)
            {
                ip = ip.MapToIPv4();
            }

            var b = ip.GetAddressBytes();
            if (b.Length == 4)
            {
                return b[0] == 127 ||
                    b[0] == 10 ||
                    (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                    (b[0] == 192 && b[1] == 168) ||
                    (b[0] == 169 && b[1] == 254) ||
                    (b[0] == 100 && b[1] >= 64 && b[1] <= 127);
            }

            return IPAddress.IPv6Loopback.Equals(ip) ||
                (b[0] == 0xfe && (b[1] & 0xc0) == 0x80) ||
                (b[0] & 0xfe) == 0xfc;
        }

        private static bool IsName(string name)
        {
            foreach (var label in name.Split('.'))
            {
                if (label.Length == 0)
                {
                    return false;
                }

                foreach (var c in label)
                {
                    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_'))
                    {
                        return false;
                    }
                }
            }

            return true;
        }
    }
}
