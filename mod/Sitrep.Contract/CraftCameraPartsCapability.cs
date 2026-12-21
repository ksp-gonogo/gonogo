using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// The <c>craftCameraParts</c> capability: which parts of each craft carry
    /// a camera. Register a provider under <see cref="Id"/> as an
    /// <see cref="ICraftCameraParts"/>. Useful for a camera Uplink whose client
    /// lists a craft's cameras only as each command centre knows the craft:
    /// what the providers say is reported by the craft, reaches each centre at
    /// that centre's signal delay, and is published as
    /// <see cref="CatalogEntry.CameraPartIds"/>. Any number of Uplinks can
    /// register, and a craft's cameras are the parts any of them names.
    /// </summary>
    /// <category>Host and Kernel</category>
    public static class CraftCameraPartsCapability
    {
        /// <summary>The capability id, <c>"craftCameraParts"</c>.</summary>
        public const string Id = "craftCameraParts";
    }

    /// <summary>
    /// Says which parts of a craft carry a camera, for
    /// <see cref="CatalogEntry.CameraPartIds"/>. Register a provider under
    /// <see cref="CraftCameraPartsCapability.Id"/>.
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface ICraftCameraParts : ISitrepProvider
    {
        /// <summary>
        /// The <c>Part.flightID</c> of each part of the craft that carries a
        /// camera now, in any order, or null when the provider cannot say for
        /// this craft, such as one that is not loaded. An empty list says the
        /// craft carries no camera. A craft no provider can say anything of
        /// keeps the list each centre last heard.
        ///
        /// <para>Called on the main thread for every craft in the game about
        /// twice a second, so it may read live game state and must answer from
        /// what the provider already holds. A provider that throws counts as
        /// not saying.</para>
        /// </summary>
        /// <param name="vesselId">The craft's id, in the <c>vessel.id.ToString()</c> form every fleet topic keys on.</param>
        IReadOnlyList<uint>? CameraPartsOf(string vesselId);
    }
}
