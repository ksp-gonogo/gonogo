using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.BodyBiomes;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>bodies.biomes.&lt;body&gt;</c> dynamic namespace: each celestial
    /// body's biome map, read from the running game the first time its Topic is
    /// subscribed and kept for the rest of the game, in the three segments of
    /// <see cref="BiomeMapFrame"/>. A body the game has no readable biome map for
    /// is kept as a frame with no segments, which a client reads as not known.
    ///
    /// <para><b>Not an Uplink discovered by attribute scan, deliberately.</b> It
    /// ships inside <c>Gonogo.dll</c> and is registered directly by
    /// <see cref="GonogoAddon"/>, the way <see cref="BodyTextureChannels"/> is.</para>
    /// </summary>
    public sealed class BodyBiomeChannels : ISitrepUplink
    {
        /*
         * The map travels as binary-lane segments, like the body maps beside it,
         * so its bytes go on the wire as they are and a station gets them
         * through the main screen's relay. The prediction needs the pixels the
         * game's lookup reads, exactly, so nothing here resamples or reduces them.
         */

        private IKeptChannelSource? _source;
        private BodyBiomeServer? _server;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "bodyBiomes",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>(),
        };

        public UplinkHealth Health() => UplinkHealth.Healthy;

        public void Register(IUplinkHost host)
        {
            if (host is not ChannelEngine engine)
            {
                throw new InvalidOperationException("biome maps need Gonogo's own channel engine as their host");
            }
            _server = new BodyBiomeServer(new UnityBodyBiomeSource(), message => GonogoLog.Info("bodies", message));
            _source = engine.RegisterKeptNamespace(BodyBiomeWire.Prefix, new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Delivery = Delivery.LossyLatest,
                /* What the program knows of a body's biomes is held at the home command like the rest of its records, so each command centre reads it after its own delay home. Whether the operator may use it is the prediction's to decide, by what an Uplink says is known. */
                Delay = DelayRole.Delayed,
                HeldAtHome = true,
                Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                OpaquePayload = true,
            });
            _source.OnSubscribed(topic =>
            {
                if (BodyBiomeWire.TryParseKey(topic.Substring(BodyBiomeWire.Prefix.Length), out var body))
                {
                    _server.Ask(body);
                }
            });
        }

        /// <summary>
        /// MAIN-THREAD, once per rendered frame in every scene: reads a few rows of
        /// each asked-for map and keeps the ones now ready, which sends each to
        /// every connection subscribed to its body.
        /// </summary>
        internal void UpdateOnMain()
        {
            if (_server == null || _source == null)
            {
                return;
            }
            foreach (var map in _server.Tick(Time.realtimeSinceStartup))
            {
                _source.KeepFromAnyThread(BodyBiomeWire.Key(map.Body), map.Frame == null ? Array.Empty<byte[]>() : map.Frame.Segments);
            }
        }
    }
}
