using UnityEngine;

namespace Gonogo.KSP.Career
{
    /// <summary>
    /// Marks a tech node researched through stock's own <c>RDTech.UnlockTech</c>,
    /// so the career gets what the R&amp;D screen gives it: the node made
    /// available, its parts bought or left to buy per
    /// <c>BypassEntryPurchaseAfterResearch</c> with <c>OnPartPurchased</c> fired
    /// for each one bought, and <c>OnTechnologyResearched</c> carrying a real
    /// <c>RDTech</c> as its host. Spends nothing: the caller charges the science
    /// first, as <c>RDTech.ResearchTech</c> does.
    /// </summary>
    internal static class StockTechResearch
    {
        public static void Unlock(ResearchAndDevelopment rnd, ProtoTechNode node)
        {
            /*
             * An RDTech is a MonoBehaviour that exists only while the R&D screen has spawned its
             * nodes, and this runs from any scene, so one is made for the call and destroyed at the
             * end of the frame. Listeners run inside UnlockTech, before that. Start never runs on
             * it, so what Start would have read (the host and the parts already bought) is set here.
             * A null host is what a life-support mod's TechResearched listener dereferenced (data.host.techID).
             */
            var holder = new GameObject("Gonogo.ResearchedTech");
            try
            {
                var tech = holder.AddComponent<RDTech>();
                tech.techID = node.techID;
                tech.scienceCost = node.scienceCost;
                tech.title = ResearchAndDevelopment.GetTechnologyTitle(node.techID);
                tech.Warmup();
                tech.host = rnd;
                var known = rnd.GetTechState(node.techID);
                if (known?.partsPurchased != null)
                {
                    tech.partsPurchased = known.partsPurchased;
                }
                tech.UnlockTech(updateGameState: true);
            }
            finally
            {
                Object.Destroy(holder);
            }
        }
    }
}
