using System;
using System.Collections.Generic;
using Sitrep.Host.BodyBiomes;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// Reads a body's biome map through the game's own public members on
    /// <c>CBAttributeMapSO</c>: its size, biomes and settings, and each pixel
    /// as the bytes the game holds. A map the game has not built reads as none.
    /// </summary>
    internal sealed class UnityBodyBiomeSource : IBodyBiomeSource
    {
        /* FlightGlobals lives for the whole game once the loading screen has built the system, the main menu included. */
        public bool BodiesLoaded
        {
            get
            {
                var bodies = FlightGlobals.fetch != null ? FlightGlobals.Bodies : null;
                return bodies != null && bodies.Count > 0;
            }
        }

        public IBodyBiomeRead? Open(string body, out string reason)
        {
            var bodies = FlightGlobals.fetch != null ? FlightGlobals.Bodies : null;
            CelestialBody? match = null;
            if (bodies != null)
            {
                foreach (var b in bodies)
                {
                    if (b != null && b.bodyName == body)
                    {
                        match = b;
                        break;
                    }
                }
            }
            if (match == null)
            {
                reason = "the game has no body of that name";
                return null;
            }
            var map = match.BiomeMap;
            if (map == null)
            {
                reason = "the body has no biome map";
                return null;
            }
            if (!map.IsCompiled || map.Width <= 0 || map.Height <= 0 || map.Attributes == null || map.Attributes.Length == 0)
            {
                reason = "the body's biome map is not built";
                return null;
            }
            reason = "";
            return new MapRead(match.bodyName, map);
        }

        private sealed class MapRead : IBodyBiomeRead
        {
            private readonly CBAttributeMapSO _map;

            public MapRead(string body, CBAttributeMapSO map)
            {
                _map = map;
                var attributes = new List<BiomeAttribute>(map.Attributes.Length);
                foreach (var a in map.Attributes)
                {
                    var c = a.mapColor;
                    attributes.Add(new BiomeAttribute(a.name, c.r, c.g, c.b, c.a));
                }
                Description = new BiomeMapDescription(
                    body,
                    map.Width,
                    map.Height,
                    map.BitsPerPixel,
                    map.exactSearch,
                    map.nonExactThreshold,
                    map.neighborColorThresh,
                    attributes);
            }

            public BiomeMapDescription Description { get; }

            public void ReadRow(int y, uint[] row)
            {
                var width = Description.Width;
                for (var x = 0; x < width; x++)
                {
                    var c = _map.GetPixelColor32(x, y);
                    row[x] = ((uint)c.r << 24) | ((uint)c.g << 16) | ((uint)c.b << 8) | c.a;
                }
            }
        }
    }
}
