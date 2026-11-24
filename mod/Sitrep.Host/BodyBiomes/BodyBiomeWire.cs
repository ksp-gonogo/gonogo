using System;

namespace Sitrep.Host.BodyBiomes
{
    /// <summary>
    /// The <c>bodies.biomes.&lt;body&gt;</c> namespace: the Topic each celestial
    /// body's biome map is sent on, keyed by the body's name as the stream
    /// reports it, escaped as one topic segment.
    /// </summary>
    public static class BodyBiomeWire
    {
        /// <summary>The namespace every body's biome map Topic sits under.</summary>
        public const string Prefix = "bodies.biomes.";

        /// <summary>The key under <see cref="Prefix"/> for the body named <paramref name="body"/>.</summary>
        public static string Key(string body) => CraftFileTopic.EscapeSegment(body);

        /// <summary>
        /// The body name a <see cref="Key"/> was made from, or <c>false</c> when
        /// <paramref name="key"/> is not one.
        /// </summary>
        public static bool TryParseKey(string key, out string body) =>
            BodyTextures.BodyTextureWire.TryParseKey(key, out body);

        /// <summary>The Topic for the body named <paramref name="body"/>.</summary>
        public static string Topic(string body) => Prefix + Key(body ?? throw new ArgumentNullException(nameof(body)));
    }
}
