using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// Answers <c>system.terrain.heights</c>: the height of the ground at each
    /// place asked for, read one place at a time from whatever knows the body.
    /// </summary>
    public static class TerrainHeightsProvider
    {
        /// <summary>The command's id.</summary>
        public const string Command = "system.terrain.heights";

        /// <summary>The most places one call may ask for. Each is a read of the game's terrain on its main thread.</summary>
        public const int MostPoints = 256;

        /// <summary>
        /// The reply for <paramref name="args"/>. <paramref name="groundOf"/>
        /// gives, for a body's name, the height of its ground at a latitude
        /// and longitude, or null for a body it does not have or one with no
        /// ground.
        /// </summary>
        public static CommandResult<TerrainHeights> Handle(
            TerrainHeightsArgs? args,
            Func<string, Func<double, double, double>?> groundOf)
        {
            if (args == null || string.IsNullOrEmpty(args.Body))
            {
                return CommandResult<TerrainHeights>.Fail(CommandErrorCode.NotFound);
            }

            var points = args.Points ?? new List<TerrainPoint>();
            if (points.Count > MostPoints)
            {
                return CommandResult<TerrainHeights>.Fail(CommandErrorCode.Range);
            }

            var ground = groundOf(args.Body);
            if (ground == null)
            {
                return CommandResult<TerrainHeights>.Fail(CommandErrorCode.NotFound);
            }

            var heights = new List<double>(points.Count);
            foreach (var point in points)
            {
                var height = point == null ? double.NaN : ground(point.Latitude, point.Longitude);
                if (double.IsNaN(height) || double.IsInfinity(height))
                {
                    return CommandResult<TerrainHeights>.Fail(CommandErrorCode.Range);
                }

                heights.Add(height);
            }

            return CommandResult<TerrainHeights>.Ok(new TerrainHeights { Heights = heights });
        }
    }
}
