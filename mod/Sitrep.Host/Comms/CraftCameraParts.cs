using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The camera parts of a craft as a roster fact: what the
    /// <see cref="ICraftCameraParts"/> providers say of it when it is read,
    /// carried in its <c>trackingStation.catalog</c> entry under
    /// <see cref="Fact"/> and heard by each centre with the rest of the entry.
    ///
    /// <para>A null fact is nobody saying, which a provider answers for a
    /// craft that is not loaded. It is never a change and never replaces what
    /// was said before.</para>
    /// </summary>
    public static class CraftCameraParts
    {
        /// <summary>The key of the fact in a <c>trackingStation.catalog</c> entry.</summary>
        public const string Fact = "cameraPartIds";

        private static readonly IReadOnlyList<ICraftCameraParts> None = new ICraftCameraParts[0];

        /// <summary>The providers registered now, or none where the capability was never declared or resolved.</summary>
        public static IReadOnlyList<ICraftCameraParts> Providers(Kernel? kernel)
        {
            if (kernel == null)
            {
                return None;
            }
            IReadOnlyList<object?> active;
            try
            {
                active = kernel.Active(CraftCameraPartsCapability.Id);
            }
            catch (InvalidOperationException)
            {
                return None;
            }
            if (active.Count == 0)
            {
                return None;
            }
            var providers = new List<ICraftCameraParts>(active.Count);
            foreach (var instance in active)
            {
                if (instance is ICraftCameraParts provider)
                {
                    providers.Add(provider);
                }
            }
            return providers;
        }

        /// <summary>
        /// The flight id of each part any provider names for the craft, as
        /// strings in ascending numeric order, or null when none of them says
        /// anything of it.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        public static IReadOnlyList<string>? Said(IReadOnlyList<ICraftCameraParts> providers, string vesselId)
        {
            SortedSet<uint>? parts = null;
            foreach (var provider in providers)
            {
                IReadOnlyList<uint>? named;
                try
                {
                    named = provider.CameraPartsOf(vesselId);
                }
                catch (Exception)
                {
                    named = null;
                }
                if (named == null)
                {
                    continue;
                }
                parts ??= new SortedSet<uint>();
                foreach (var part in named)
                {
                    parts.Add(part);
                }
            }
            if (parts == null)
            {
                return null;
            }
            var ids = new string[parts.Count];
            var at = 0;
            foreach (var part in parts)
            {
                ids[at++] = part.ToString(CultureInfo.InvariantCulture);
            }
            return ids;
        }

        /// <summary>Whether two values of the fact name the same parts, in whatever order and whatever kind of list each is held in.</summary>
        public static bool Same(object? a, object? b)
        {
            if (a == null || b == null)
            {
                return a == null && b == null;
            }
            if (!(a is IEnumerable listA) || !(b is IEnumerable listB))
            {
                return Equals(a, b);
            }
            var parts = new HashSet<object?>();
            foreach (var part in listA)
            {
                parts.Add(part);
            }
            var others = new HashSet<object?>();
            foreach (var part in listB)
            {
                if (!parts.Contains(part))
                {
                    return false;
                }
                others.Add(part);
            }
            return others.Count == parts.Count;
        }

        /// <summary>
        /// The entry <paramref name="now"/>, naming the parts
        /// <paramref name="before"/> named where it says nothing of them
        /// itself. The same instance where there is nothing to keep.
        /// </summary>
        public static IReadOnlyDictionary<string, object?> KeptWhereUnsaid(
            IReadOnlyDictionary<string, object?> now, IReadOnlyDictionary<string, object?> before)
        {
            if ((now.TryGetValue(Fact, out var said) && said != null)
                || !before.TryGetValue(Fact, out var kept)
                || kept == null)
            {
                return now;
            }
            var entry = new Dictionary<string, object?>(now.Count + 1, StringComparer.Ordinal);
            foreach (var fact in now)
            {
                entry[fact.Key] = fact.Value;
            }
            entry[Fact] = kept;
            return entry;
        }
    }
}
