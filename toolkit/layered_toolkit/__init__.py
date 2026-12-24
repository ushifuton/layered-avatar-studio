"""Local tools for layered avatar parts: intake, ROI preparation, alignment and gen-mask.

Nothing here talks to an image-generation service. AGY sends the prepared crops to Nano Banana 3
and saves the results; these tools only read and write files under models/<name>/.
"""
